# Required Libraries:
# Flask (for web server)
# pypresence (for Discord Rich Presence)
# Flask-Cors (for handling cross-origin requests from the browser extension)
# pystray (for system tray icon)
# Pillow (PIL - dependency for pystray, for image handling)

# Install them using pip:
# pip install Flask pypresence Flask-Cors pystray Pillow

import os
from flask import Flask, request, jsonify
from flask_cors import CORS
from pypresence import Presence
import time
import threading
import logging
import sys
from PIL import Image
from pystray import Icon, Menu, MenuItem

# --- CONFIGURATION ---
# PASTE YOUR DISCORD APPLICATION'S CLIENT ID HERE.
# This is from your Discord Developer Portal -> Your Application -> General Information
CLIENT_ID = "1400493177974296686"
PORT = 9876 # Port for the local Flask server to listen on

# --- LOGGING CONFIGURATION ---
# Configure logging to show messages in the console and save to a file
logging.basicConfig(
    level=logging.INFO, # Set to logging.DEBUG for more verbose output
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.StreamHandler(), # Output logs to console
        logging.FileHandler("discord_presence.log") # Output logs to a file
    ]
)
logger = logging.getLogger(__name__)

# --- DISCORD CONNECTION RETRY CONFIGURATION ---
MAX_DISCORD_CONNECT_RETRIES = 60  # Try for 60 * 5 seconds = 300 seconds (5 minutes)
DISCORD_RETRY_DELAY_SECONDS = 5   # Wait 5 seconds between retries

# Initialize Flask app
app = Flask(__name__)
# Enable CORS for all origins and routes to allow communication from the browser extension
CORS(app) 

# Global variable for the Rich Presence connection object
RPC = None
# Global variable for the pystray icon object
tray_icon = None

def setup_discord_presence():
    """
    Initializes and connects to Discord Rich Presence.
    Includes a retry mechanism to handle Discord client startup delays.
    """
    global RPC # Declare RPC as global because we assign a new Presence object to it
    logger.info("Attempting to connect to Discord Rich Presence...")
    
    retries = 0
    while retries < MAX_DISCORD_CONNECT_RETRIES:
        try:
            RPC = Presence(CLIENT_ID) # Assigns new object to RPC
            RPC.connect()              # Attempt to connect
            logger.info("Successfully connected to Discord.")
            
            # Set an initial state after successful connection
            RPC.update(
                state="Waiting for a class...",
                details="No lesson active",
                start=int(time.time()) # Starts the "elapsed" timer
            )
            logger.info("Initial Discord presence set.")
            return # Exit the function on successful connection
        except Exception as e:
            retries += 1
            logger.warning(
                f"Could not connect to Discord (attempt {retries}/{MAX_DISCORD_CONNECT_RETRIES}). "
                f"Is Discord running and fully loaded? Error: {e}"
            )
            if retries < MAX_DISCORD_CONNECT_RETRIES:
                logger.info(f"Retrying Discord connection in {DISCORD_RETRY_DELAY_SECONDS} seconds...")
                time.sleep(DISCORD_RETRY_DELAY_SECONDS)
            else:
                logger.error(f"Failed to connect to Discord after {MAX_DISCORD_CONNECT_RETRIES} attempts. Giving up.")
                RPC = None # Ensure RPC is None if connection ultimately fails
                return # Exit the function after maximum retries

@app.route('/update_presence', methods=['POST'])
def update_presence():
    """
    Flask endpoint to receive data from the browser extension and update Discord Rich Presence.
    """
    # Declare RPC as global because we might reassign it to None in the except block
    global RPC 
    logger.debug("Received request on /update_presence endpoint.")
    
    # If RPC is None, it means the initial connection failed or was lost
    if not RPC: # Reads RPC
        logger.warning("Discord connection not established or lost. Cannot update presence.")
        return jsonify({"status": "error", "message": "Discord connection not established."}), 500

    data = request.json
    lesson_name = data.get('lesson')
    custom_state = data.get('state')
    custom_details = data.get('details')

    logger.debug(f"Received data: {data}")

    try:
        if lesson_name:
            logger.info(f"Updating Discord presence to active lesson: {lesson_name}")
            RPC.update( # Reads RPC
                details="Currently in a class:",
                state=lesson_name,
                large_image="large_image_key", # Optional: Set up images in Discord Dev Portal
                large_text="Studying",
                start=int(time.time())
            )
            return jsonify({"status": "success", "message": "Presence updated to active lesson."})
        elif custom_state or custom_details:
            logger.info(f"Updating Discord presence to custom state: State='{custom_state}', Details='{custom_details}'")
            RPC.update( # Reads RPC
                state=custom_state if custom_state else "Idle",
                details=custom_details if custom_details else "Not in a lecture",
                start=None,      # Crucial: setting start=None clears the elapsed time on Discord
                large_image=None, # Clear large image
                large_text=None  # Clear large text
            )
            return jsonify({"status": "success", "message": "Presence updated to idle/custom state."})
        else:
            logger.warning("No valid lesson name or custom state/details provided in the request.")
            return jsonify({"status": "error", "message": "No valid data provided."}), 400

    except Exception as e:
        logger.error(f"Failed to update presence. Connection might be lost: {e}")
        # If Discord connection is lost during an update, set RPC to None
        # so setup_discord_presence can attempt to re-connect.
        global RPC # This declaration is correct here as RPC might be assigned None
        RPC = None 
        return jsonify({"status": "error", "message": "Failed to update Discord presence."}), 500

def start_flask_app():
    """Function to run the Flask app in a separate thread."""
    app.run(port=PORT)

def on_quit_clicked(icon, item):
    """Callback function for the 'Quit' menu item in the system tray."""
    logger.info("Quitting application from system tray.")
    
    # --- IMPORTANT: No 'global RPC' is needed here because we only READ RPC, not assign to it ---
    if RPC: # Reads RPC
        try:
            RPC.close() # Reads RPC
            logger.info("Discord RPC connection closed gracefully.")
        except Exception as e:
            logger.warning(f"Error closing Discord RPC connection: {e}")
    
    icon.stop() # Stop the pystray icon's main event loop (this allows the program to exit)
    sys.exit(0) # Ensure the entire Python process exits cleanly

def setup_tray_icon():
    """
    Creates and runs the system tray icon for the application.
    Loads 'icon.ico' from the script's directory, or uses a fallback.
    """
    global tray_icon # Declare tray_icon as global because we assign the Icon object to it
    
    try:
        # Get the directory where the executable (or script) is located
        # This helps find icon.ico when running as a standalone EXE.
        base_path = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
        icon_path = os.path.join(base_path, "icon.ico")
        image = Image.open(icon_path) # This line opens the icon file
    except FileNotFoundError:
        logger.warning(f"icon.ico not found at {icon_path} for tray icon. Using a fallback green square.")
        image = Image.new('RGB', (64, 64), 'green') # Fallback image
    except Exception as e:
        logger.error(f"Error loading icon.ico for tray icon: {e}. Using a fallback green square.")
        image = Image.new('RGB', (64, 64), 'green')

    menu = Menu(
        MenuItem('My Study Status', None, enabled=False),  # Non-clickable title for the menu
        Menu.SEPARATOR, # A line separator in the menu
        MenuItem('Quit', on_quit_clicked) # Menu item to quit the application
    )

    tray_icon = Icon( # Assigns the Icon object to tray_icon
        name='my-study-status-app', # Unique name for the icon
        icon=image,                 # The image for the icon
        title='My Study Status',    # Tooltip text when hovering over the icon
        menu=menu                   # The context menu for the icon
    )
    
    # Run the icon. This starts the main loop for the tray icon.
    # It must be run in the main thread to keep the program alive.
    tray_icon.run()

# --- Main execution block ---
if __name__ == '__main__':
    logger.info("Starting local server for Discord Presence...")

    # Start the Flask app in a separate daemon thread.
    # Daemon threads will automatically exit when the main program (tray icon) stops.
    flask_thread = threading.Thread(target=start_flask_app, daemon=True)
    flask_thread.start()
    logger.info(f"Flask app starting on port {PORT}...")

    # Start Discord presence setup in another separate daemon thread.
    # This thread will handle the connection retries to Discord.
    discord_thread = threading.Thread(target=setup_discord_presence, daemon=True)
    discord_thread.start()

    # Run the system tray icon in the main thread.
    # This keeps the main process alive, which in turn keeps the daemon threads (Flask, Discord) running.
    logger.info("Starting system tray icon. Check the system tray for 'My Study Status'.")
    setup_tray_icon()