// This script runs in the context of the website. It replaces the Tampermonkey script.
(function() {
    'use strict';

    // --- Configuration ---
    const LOCAL_SERVER_URL = 'http://127.0.0.1:9876/update_presence';
    let lastKnownLessonName = null;
    let updatePresenceTimer = null;
    const UPDATE_PRESENCE_DELAY = 1000; // 1 second debounce for immediate checks
    const POLLING_INTERVAL = 5000; // Check every 5 seconds for background updates

    // Variable to hold the directory handle in memory during the session
    let _currentSessionDirectoryHandle = null;

    // Element for the action button, defined globally so we can remove it later
    const actionBtn = document.createElement('button');
    let isButtonVisible = false; // Track if the button is currently in the DOM

    /**
     * Replaces Tampermonkey's GM_xmlhttpRequest with the standard fetch API.
     * @param {object} data - The JSON data to send.
     */
    function sendDataToLocalServer(data) {
        console.log('Sending data to local server:', data);
        fetch(LOCAL_SERVER_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(data)
        })
        .then(response => response.json())
        .then(response => {
            console.log('Successfully sent data to local server:', response);
        })
        .catch(error => {
            console.error('Error connecting to local server:', error);
        });
    }

    /**
     * Asks the user for permission to access a directory and stores the handle persistently.
     * @returns {FileSystemDirectoryHandle|null} The directory handle or null if permission denied.
     */
    async function getDirectory() {
        if (_currentSessionDirectoryHandle) {
            try {
                const permissionStatus = await _currentSessionDirectoryHandle.queryPermission({ mode: 'readwrite' });
                if (permissionStatus === 'granted') {
                    console.log("DEBUG: Reusing in-session directory handle.");
                    return _currentSessionDirectoryHandle;
                }
            } catch (e) {
                console.warn("DEBUG: In-session directory handle no longer valid, will re-prompt if needed:", e);
                _currentSessionDirectoryHandle = null;
            }
        }

        try {
            const handle = await window.showDirectoryPicker({
                mode: 'readwrite'
            });

            const permissionStatus = await handle.queryPermission({ mode: 'readwrite' });
            if (permissionStatus === 'granted') {
                console.log("DEBUG: Directory access granted or re-obtained persistently.");
                _currentSessionDirectoryHandle = handle;
                
                console.log("DEBUG: Attempting to set 'hasPickedDirectory' to true in storage.");
                await chrome.storage.local.set({ hasPickedDirectory: true });
                console.log("DEBUG: 'hasPickedDirectory' flag successfully set in storage.");

                return handle;
            } else {
                console.log("DEBUG: Directory access not granted persistently for new pick.");
                _currentSessionDirectoryHandle = null;
                return null;
            }

        } catch (err) {
            console.error('DEBUG: Error picking directory or permission denied:', err);
            if (isButtonVisible) {
                alert('You need to select a folder to save the file for the HTML saving feature.');
            }
            _currentSessionDirectoryHandle = null;
            return null;
        }
    }

    /**
     * Extracts lesson name from the page content using specific DOM selectors,
     * differentiating between Careerwill.com content and other websites.
     * @returns {string|null} The active content name or null if none found.
     */
    function extractLessonName() {
        try {
            const currentUrl = new URL(window.location.href);
            const hostname = currentUrl.hostname;
            const pageType = currentUrl.searchParams.get('type');
            const pathname = currentUrl.pathname;

            let detectedName = null;
            const isCareerwillSite = hostname === 'web.careerwill.com';

            if (isCareerwillSite) {
                if (pageType === 'class' || pathname.includes('/player')) {
                    const visibleTitleElement = document.querySelector('a.inline-flex.items-center.gap-1 p.mui-style-1hs3viy');
                    if (visibleTitleElement) {
                        const fullText = visibleTitleElement.textContent.trim();
                        detectedName = fullText.replace(/Achiever Online\s*\s*\/\s*\s*\s*/, '').trim();
                        console.debug('DEBUG: Extracted from Careerwill video page (Strategy 1):', detectedName);
                    }

                    const nextDataScript = document.getElementById('__NEXT_DATA__');
                    if (nextDataScript && nextDataScript.textContent) {
                        try {
                            const jsonData = JSON.parse(nextDataScript.textContent);
                            const lessonNameFromNextData = jsonData?.props?.pageProps?.classDetailsData?.lessonName;
                            if (lessonNameFromNextData && typeof lessonNameFromNextData === 'string') {
                                if (!detectedName) {
                                    detectedName = lessonNameFromNextData;
                                    console.debug('DEBUG: Extracted from __NEXT_DATA__ (Careerwill Video Fallback):', detectedName);
                                }
                            }
                        } catch (jsonError) {
                            console.warn('DEBUG: Could not parse __NEXT_DATA__ script content (Careerwill Video Fallback):', jsonError);
                        }
                    }

                } else if (pageType === 'notes') {
                    const notesModalTitleElement = document.querySelector('div[role="dialog"] .mui-style-9845ih');
                    if (notesModalTitleElement) {
                        detectedName = notesModalTitleElement.textContent.trim();
                        console.debug('DEBUG: Extracted from Careerwill notes page (Strategy 2 - Modal View):', detectedName);
                    } else {
                        console.debug('DEBUG: No active notes modal found on Careerwill. Returning null for notes list page.');
                        return null;
                    }
                } else { 
                    console.debug('DEBUG: Other Careerwill page type, not active lesson/notes. Returning null.');
                    return null;
                }
            } else { 
                // --- Logic for General Websites (NOT Careerwill.com) ---
                const pageTitle = document.title;
                const domainName = hostname; 
                
                if (pageTitle && pageTitle.length > 0) {
                    detectedName = pageTitle.length > 80 ? pageTitle.substring(0, 77) + '...' : pageTitle;
                    console.debug('DEBUG: Extracted from general website (Page Title):', detectedName);
                } else if (domainName && domainName.length > 0) {
                    detectedName = domainName;
                    console.debug('DEBUG: Extracted from general website (Domain Name):', detectedName);
                } else {
                    console.debug('DEBUG: No title or domain found for general website. Returning null.');
                    return null;
                }
            }

            if (detectedName) {
                return detectedName.replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
            }

            console.debug('DEBUG: Final check: Name not found on any page type. Returning null.');
            return null;

        } catch (err) {
            console.error('DEBUG: Error in extractLessonName:', err);
            return null;
        }
    }

    /**
     * Determines the current activity and sends it to the Discord server.
     */
    function attemptUpdateDiscordPresence() {
        clearTimeout(updatePresenceTimer);
        updatePresenceTimer = setTimeout(() => {
            const currentActivityName = extractLessonName();
            const hostname = new URL(window.location.href).hostname;
            const isCareerwillSite = hostname === 'web.careerwill.com';

            if (currentActivityName && currentActivityName !== lastKnownLessonName) {
                console.log('Detected new Activity Name:', currentActivityName);
                
                let detailsText;
                let stateText;

                if (isCareerwillSite) {
                    const pageType = new URL(window.location.href).searchParams.get('type');
                    detailsText = (pageType === 'notes') ? "Viewing Class Notes:" : "Currently in a class:";
                    stateText = currentActivityName;
                } else {
                    detailsText = "Browse the web:";
                    stateText = currentActivityName;
                }

                sendDataToLocalServer({
                    details: detailsText,
                    state: stateText
                });
                lastKnownLessonName = currentActivityName;

            } else if (!currentActivityName && lastKnownLessonName !== null) {
                // If currentActivityName is null (e.g., on Careerwill dashboard, or an empty website page),
                // and we had a previous activity, clear the presence.
                console.log('No active content detected. Clearing Discord presence.');
                sendDataToLocalServer({
                    state: "Doing nothing",          // Changed from "Waiting for content..."
                    details: "Waiting on empty tab"  // Changed from "No active page"
                });
                lastKnownLessonName = null;
            } else if (currentActivityName === lastKnownLessonName) {
                console.debug('Activity name is the same, no update needed.');
            } else if (!currentActivityName && lastKnownLessonName === null) {
                console.debug('No activity name found and already in idle state, no update needed.');
            }
        }, UPDATE_PRESENCE_DELAY);
    }

    // --- THIS IS THE UPDATED FUNCTION ---
    async function processPage() {
        console.log('Manual trigger: Processing page...');

        let filename;
        try {
            const currentUrl = new URL(window.location.href);
            // First, still check the URL for class_id
            filename = currentUrl.searchParams.get('class_id');

            // If not in URL, check the __NEXT_DATA__ script
            if (!filename) {
                const nextDataScript = document.getElementById('__NEXT_DATA__');
                if (nextDataScript && nextDataScript.textContent) {
                    const jsonData = JSON.parse(nextDataScript.textContent);
                    
                    // --- FIX IS HERE ---
                    // Updated path to look for the class_id, similar to where 'lessonName' is found.
                    // It might be named 'classId', 'id', or '_id'. We'll check for common variations.
                    const classDetails = jsonData?.props?.pageProps?.classDetailsData;
                    filename = classDetails?.classId || classDetails?.id || classDetails?._id || classDetails?.class_id;

                    if (!filename) {
                         throw new Error('class_id not found in the new data path inside __NEXT_DATA__.');
                    }
                } else {
                    throw new Error('__NEXT_DATA__ script tag not found.');
                }
            }
        } catch (e) {
            console.error("Could not find a unique ID for the filename. Falling back to timestamp.", e);
            filename = `page_${Date.now()}`;
        }

        const dirHandle = await getDirectory();
        if (dirHandle) {
            try {
                const permissionStatus = await dirHandle.queryPermission({ mode: 'readwrite' });
                if (permissionStatus === 'granted') {
                    const fileHandle = await dirHandle.getFileHandle(`${filename}.txt`, { create: true });
                    const writable = await fileHandle.createWritable();
                    const htmlContent = document.documentElement.outerHTML;
                    await writable.write(htmlContent);
                    await writable.close();
                    console.log(`Successfully saved/updated ${filename}.txt`);

                    console.log("DEBUG: HTML save successful. Checking if button needs removal.");
                    if (isButtonVisible && actionBtn.parentNode) {
                        actionBtn.parentNode.removeChild(actionBtn);
                        isButtonVisible = false;
                        console.log("DEBUG: Setup button removed after successful directory selection and save.");
                    } else if (!isButtonVisible) {
                         console.log("DEBUG: Button was already invisible, no removal needed.");
                    } else {
                         console.log("DEBUG: Button was visible but parent node missing, removal skipped.");
                    }

                } else {
                    console.warn('DEBUG: Permission to write to directory was revoked or not granted.');
                    alert('Permission to save HTML was revoked. Please click the button again to re-select the folder.');
                }
            } catch (err) {
                console.error('DEBUG: Error saving file:', err);
                alert(`Could not save the file. See console for details.`);
            }
        } else {
            console.log('DEBUG: No directory selected or permission denied, skipping HTML save.');
        }

        attemptUpdateDiscordPresence();
    }
    // --- END OF UPDATED FUNCTION ---

    // --- Automatic Presence Update Logic ---
    (function(history){
        const pushState = history.pushState;
        history.pushState = function(state) {
            if (typeof history.onpushstate == "function") {
                history.onpushstate({state: state});
            }
            window.dispatchEvent(new Event('locationchange'));
            return pushState.apply(history, arguments);
        };

        const replaceState = history.replaceState;
        history.replaceState = function(state) {
            if (typeof history.onreplacestate == "function") {
                history.onreplacestate({state: state});
            }
            window.dispatchEvent(new Event('locationchange'));
            return replaceState.apply(history, arguments);
        };

        window.addEventListener('popstate', function() {
            window.dispatchEvent(new Event('locationchange'));
        });

    })(window.history);

    window.addEventListener('locationchange', () => {
        console.log('URL changed, attempting Discord presence update...');
        attemptUpdateDiscordPresence();
    });

    const observerConfig = { childList: true, subtree: true, attributes: true, characterData: true };
    const observer = new MutationObserver((mutationsList, observer) => {
        attemptUpdateDiscordPresence();
    });

    observer.observe(document.body, observerConfig);

    window.addEventListener('beforeunload', () => {
        console.log('Page is unloading. Attempting to clear Discord presence...');
        if (lastKnownLessonName !== null) {
            fetch(LOCAL_SERVER_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ state: "Offline", details: "Browser tab closed" }),
                keepalive: true
            }).catch(e => console.error('Unload fetch failed:', e));
        }
    });

    // --- Conditional Button Setup ---
    async function setupActionButton() {
        console.log("DEBUG: Checking storage for 'hasPickedDirectory' status...");
        const result = await chrome.storage.local.get('hasPickedDirectory');
        const hasPickedDirectory = result.hasPickedDirectory; // Boolean or undefined
        console.log(`DEBUG: 'hasPickedDirectory' in storage: ${hasPickedDirectory}`);

        if (!hasPickedDirectory) {
            actionBtn.textContent = '💾 Save & Setup Folder';
            actionBtn.style.position = 'fixed';
            actionBtn.style.bottom = '15px';
            actionBtn.style.right = '15px';
            actionBtn.style.zIndex = '9999';
            actionBtn.style.backgroundColor = '#5865F2';
            actionBtn.style.color = 'white';
            actionBtn.style.border = 'none';
            actionBtn.style.padding = '12px 18px';
            actionBtn.style.borderRadius = '8px';
            actionBtn.style.cursor = 'pointer';
            actionBtn.style.fontSize = '14px';
            actionBtn.style.fontWeight = 'bold';
            actionBtn.style.boxShadow = '0 4px 10px rgba(0,0,0,0.2)';
            actionBtn.style.fontFamily = 'sans-serif';

            actionBtn.addEventListener('click', processPage, false);
            document.body.appendChild(actionBtn);
            isButtonVisible = true;
            console.log("DEBUG: Setup button displayed (for first-time directory selection).");
        } else {
            console.log("DEBUG: Directory already picked persistently. Button not displayed.");
            isButtonVisible = false;
        }
    }

    // Initial check when the script loads or page reloads
    console.log('Script loaded, performing initial Discord presence check...');
    attemptUpdateDiscordPresence();
    setupActionButton();

    // --- Start Periodic Check ---
    console.log(`DEBUG: Starting periodic presence check every ${POLLING_INTERVAL / 1000} seconds.`);
    setInterval(attemptUpdateDiscordPresence, POLLING_INTERVAL);

})();