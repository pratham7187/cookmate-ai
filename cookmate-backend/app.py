import os
import io
import re
import datetime
import tempfile
import asyncio
import shutil
import csv
import base64
import json
import sys
import secrets
from functools import wraps

from flask import Flask, jsonify, request, send_from_directory, render_template, send_file
from flask_cors import CORS
from pymongo import MongoClient
from bson.objectid import ObjectId
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename
import requests
from dotenv import load_dotenv

load_dotenv()

# Add training folder to path so we can import cook.py
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'training'))

# Import scaling utilities
from scaleIngredients import scale_ingredient_dynamically, get_ingredient_category

# Import cook.py for fuzzy recipe search
try:
    from cook import find_best_recipe
    COOK_AVAILABLE = True
except ImportError as e:
    print(f"Warning: cook.py not available: {e}")
    COOK_AVAILABLE = False

# Templates/static
TEMPLATE_DIR = "Templates" if os.path.exists("Templates") else "."
app = Flask(__name__, static_folder='static', template_folder=TEMPLATE_DIR)

# Configure CORS with allowed origins
ALLOWED_ORIGINS = os.getenv('ALLOWED_ORIGINS', 'http://localhost:5000,http://localhost:3000,https://*.builder.io').split(',')
CORS(
    app,
    origins=ALLOWED_ORIGINS,
    supports_credentials=True,
    allow_headers=['Content-Type', 'Authorization'],
    expose_headers=['Content-Type'],
    methods=['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
)

@app.after_request
def apply_security_headers(resp):
    """Apply security headers to all responses"""
    # Allow Builder to iframe your app and set secure CORS headers
    resp.headers["Content-Security-Policy"] = (
        "frame-ancestors 'self' http://localhost:* http://127.0.0.1:* https://*.builder.io; "
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline';"
    )

    # Security headers
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "SAMEORIGIN"
    resp.headers["X-XSS-Protection"] = "1; mode=block"
    resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

    # Set CORS origin from request if it's in allowed list
    origin = request.headers.get('Origin')
    if origin:
        # Check if origin matches allowed patterns
        for allowed in ALLOWED_ORIGINS:
            if allowed == '*':
                resp.headers["Access-Control-Allow-Origin"] = origin
                break
            elif allowed.startswith('https://*.'):
                # Handle wildcard subdomains
                allowed_domain = allowed.replace('https://*.', '')
                if origin.endswith(allowed_domain) or origin == f"https://{allowed_domain}":
                    resp.headers["Access-Control-Allow-Origin"] = origin
                    break
            elif origin == allowed or origin.startswith(allowed.replace('*', '')):
                resp.headers["Access-Control-Allow-Origin"] = origin
                break

    return resp


# Admin config
# Default admin credentials (can be overridden via environment variables)
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@gmail.com")

# Helper function for safe datetime comparison
def is_token_expired(expires_at):
    """
    Safely check if a token has expired, handling both naive and aware datetimes.
    Returns True if expired, False otherwise.
    """
    if not expires_at or not isinstance(expires_at, datetime.datetime):
        return False

    # Get current time in UTC
    now = datetime.datetime.now(datetime.timezone.utc)

    # If expires_at is naive (no timezone info), make it aware
    if expires_at.tzinfo is None:
        # Assume naive datetimes from DB are in UTC
        expires_at = expires_at.replace(tzinfo=datetime.timezone.utc)

    # Compare
    return now > expires_at

# Admin Authentication Decorator
def require_admin_auth(f):
    """Decorator to enforce Bearer token authentication and admin status"""
    @wraps(f)
    def decorated_function(*args, **kwargs):
        auth_header = request.headers.get('Authorization', '')
        token = ''

        # Extract Bearer token
        if auth_header.startswith('Bearer '):
            token = auth_header.split(' ', 1)[1].strip()

        if not token:
            return jsonify({"error": "No Bearer token provided"}), 401

        # Find user with valid token
        user = users_collection.find_one({"session_token": token})
        if not user:
            return jsonify({"error": "Invalid or expired token"}), 401

        # Check admin status
        if not user.get("isAdmin", False):
            return jsonify({"error": "Admin access required"}), 403

        # Check token expiry
        expires_at = user.get("token_expires_at")
        if is_token_expired(expires_at):
            users_collection.update_one({"_id": user["_id"]}, {"$unset": {"session_token": ""}})
            return jsonify({"error": "Token expired"}), 401

        # Attach user to request for downstream use
        request.admin_user = user
        return f(*args, **kwargs)
    return decorated_function

# Mongo
MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017/")
client = MongoClient(MONGO_URI)
db = client.cookmate
recipes_collection = db.recipes
users_collection = db.users
pantry_collection = db.pantry
favorites_collection = db.favorites
feedback_collection = db.feedback
user_preferences = db.user_preferences
cooking_feedback = db.cooking_feedback

# Create database indexes for security and performance
def create_database_indexes():
    """Create indexes for frequently queried fields"""
    try:
        # Auth and user management indexes
        users_collection.create_index("email", unique=True)
        users_collection.create_index("session_token")
        users_collection.create_index([("token_expires_at", 1)], expireAfterSeconds=0)

        # Recipe and content indexes
        recipes_collection.create_index("name")
        recipes_collection.create_index("cuisine")

        # Pantry indexes
        pantry_collection.create_index([("user", 1), ("added_at", -1)])

        # Favorites indexes
        favorites_collection.create_index([("user", 1), ("recipeId", 1)], unique=True)

        # Feedback indexes
        feedback_collection.create_index("recipeId")
        feedback_collection.create_index("created_at")

        print("✓ Database indexes created successfully")
    except Exception as e:
        print(f"⚠ Error creating database indexes: {str(e)}")

# Create indexes on startup
try:
    create_database_indexes()
except Exception as e:
    print(f"Index creation failed: {str(e)}")

# Security Configuration
TOKEN_EXPIRY_HOURS = int(os.getenv('TOKEN_EXPIRY_HOURS', '24'))
MAX_UPLOAD_SIZE = int(os.getenv('MAX_UPLOAD_SIZE', 5 * 1024 * 1024))  # 5MB
UPLOAD_FOLDER = 'static/uploads'
ALLOWED_EXTENSIONS = {'jpg', 'jpeg', 'png', 'gif', 'webp'}
ALLOWED_MIME_TYPES = {'image/jpeg', 'image/png', 'image/gif', 'image/webp'}
os.makedirs(UPLOAD_FOLDER, exist_ok=True)

def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS

def validate_upload_file(file_obj):
    """Comprehensive file upload validation"""
    if not file_obj:
        return False, "No file provided"

    # Check file size
    file_obj.seek(0, 2)
    file_size = file_obj.tell()
    file_obj.seek(0)

    if file_size > MAX_UPLOAD_SIZE:
        return False, f"File size exceeds {MAX_UPLOAD_SIZE // (1024*1024)}MB limit"

    if file_size == 0:
        return False, "File is empty"

    # Check extension
    if not allowed_file(file_obj.filename):
        return False, "Invalid file extension"

    # Check MIME type
    from werkzeug.datastructures import FileStorage
    mime_type = file_obj.content_type or 'application/octet-stream'
    if mime_type not in ALLOWED_MIME_TYPES:
        return False, f"Invalid file type: {mime_type}"

    return True, "Valid"

# Ensure a default admin user exists during development (only if ENABLE_ADMIN_SEED is true)
try:
    ENABLE_ADMIN_SEED = os.getenv('ENABLE_ADMIN_SEED', 'false').lower() == 'true'
    if ENABLE_ADMIN_SEED:
        DEFAULT_ADMIN_EMAIL = ADMIN_EMAIL
        DEFAULT_ADMIN_PASS = os.getenv('DEFAULT_ADMIN_PASS')
        if not DEFAULT_ADMIN_PASS:
            raise ValueError('DEFAULT_ADMIN_PASS environment variable is required when ENABLE_ADMIN_SEED=true')
        # Upsert the admin user to ensure known credentials during development
        hashed = generate_password_hash(DEFAULT_ADMIN_PASS)
        users_collection.update_one(
            {"email": DEFAULT_ADMIN_EMAIL},
            {"$set": {"email": DEFAULT_ADMIN_EMAIL, "password": hashed, "isAdmin": True, "created_at": datetime.datetime.now(datetime.timezone.utc)}},
            upsert=True
        )
        print(f"Ensured default admin user: {DEFAULT_ADMIN_EMAIL}")
    else:
        print('Admin seed disabled. Set ENABLE_ADMIN_SEED=true to enable.')
except Exception as _e:
    # If DB not available at import time, skip seeding; it will be harmless
    print('Admin seed skipped or failed:', str(_e))

# Static
@app.route('/static/<path:filename>')
def serve_static(filename): return send_from_directory('static', filename)
@app.route('/static/images/<path:filename>')
def serve_recipe_image(filename): return send_from_directory('static/images', filename)
@app.route('/static/uploads/<path:filename>')
def serve_upload(filename): return send_from_directory(UPLOAD_FOLDER, filename)

# Health Check
@app.route('/api/health', methods=['GET'])
def health_check():
    """Check the health of the application and its dependencies."""
    try:
        # Try to ping MongoDB
        db.command('ping')
        return jsonify({
            "status": "healthy",
            "mongodb": "connected",
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
        }), 200
    except Exception as e:
        return jsonify({
            "status": "unhealthy",
            "mongodb": "disconnected",
            "error": str(e),
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
        }), 503

# Pages
@app.route('/')
@app.route('/home')
@app.route('/recipes')
@app.route('/recipe-detail')
@app.route('/pantry')
@app.route('/profile')
@app.route('/feedback')
@app.route('/admin')
def index(): return render_template('index.html')

# Helpers
def to_recipe_id(name: str) -> str: return (name or '').strip().lower().replace(' ', '-')
def from_recipe_id(recipe_id: str) -> str: return (recipe_id or '').replace('-', ' ').title()
def round_qty(val):
    if isinstance(val, (int,float)):
        v=round(float(val),2); return int(v) if v.is_integer() else v
    return val

# Comprehensive ingredient substitution rules with 40-50 alternatives each
SUBSTITUTION_RULES = {
    "Oil": ["Ghee", "Butter", "Coconut Oil", "Mustard Oil", "Sesame Oil", "Groundnut Oil", "Sunflower Oil", "Vegetable Oil", "Canola Oil", "Olive Oil", "Avocado Oil", "Peanut Oil", "Safflower Oil", "Soybean Oil", "Rice Bran Oil", "Walnut Oil", "Macadamia Oil", "Grapeseed Oil", "Almond Oil", "Apricot Kernel Oil", "Palm Oil", "Neem Oil", "Coconut Cream", "Clarified Butter", "Lard", "Tallow", "Duck Fat", "Goose Fat", "Bacon Fat", "Schmaltz", "Shortening", "Vegetable Shortening", "Animal Fat", "Rendered Beef Fat", "Rendered Chicken Fat", "Argan Oil", "Jojoba Oil", "Hazelnut Oil", "Pistachio Oil", "Coconut Milk", "Cashew Cream"],
    "Ghee": ["Oil", "Butter", "Coconut Oil", "Mustard Oil", "Sesame Oil", "Groundnut Oil", "Clarified Butter", "Vegetable Oil", "Canola Oil", "Sunflower Oil", "Olive Oil", "Peanut Oil", "Safflower Oil", "Soybean Oil", "Rice Bran Oil", "Walnut Oil", "Avocado Oil", "Almond Oil", "Coconut Cream", "Lard", "Tallow", "Duck Fat", "Goose Fat", "Bacon Fat", "Rendered Beef Fat", "Rendered Chicken Fat", "Shortening", "Neem Oil", "Palm Oil", "Grapeseed Oil", "Macadamia Oil", "Apricot Kernel Oil", "Argan Oil", "Hazelnut Oil", "Pistachio Oil", "Jojoba Oil", "Cashew Cream", "Almond Cream", "Sesame Paste"],
    "Butter": ["Oil", "Ghee", "Coconut Oil", "Mustard Oil", "Vegetable Oil", "Coconut Cream", "Clarified Butter", "Sunflower Oil", "Canola Oil", "Olive Oil", "Peanut Oil", "Sesame Oil", "Safflower Oil", "Soybean Oil", "Groundnut Oil", "Rice Bran Oil", "Walnut Oil", "Avocado Oil", "Almond Oil", "Lard", "Tallow", "Duck Fat", "Goose Fat", "Bacon Fat", "Rendered Beef Fat", "Rendered Chicken Fat", "Shortening", "Neem Oil", "Palm Oil", "Grapeseed Oil", "Macadamia Oil", "Apricot Kernel Oil", "Argan Oil", "Hazelnut Oil", "Pistachio Oil", "Cashew Cream", "Almond Cream", "Tahini", "Date Paste"],
    "Coconut Oil": ["Oil", "Ghee", "Butter", "Mustard Oil", "Vegetable Oil", "Sunflower Oil", "Sesame Oil", "Groundnut Oil", "Canola Oil", "Olive Oil", "Peanut Oil", "Safflower Oil", "Soybean Oil", "Rice Bran Oil", "Walnut Oil", "Avocado Oil", "Almond Oil", "Coconut Cream", "Clarified Butter", "Lard", "Tallow", "Duck Fat", "Goose Fat", "Bacon Fat", "Rendered Beef Fat", "Rendered Chicken Fat", "Shortening", "Neem Oil", "Palm Oil", "Grapeseed Oil", "Macadamia Oil", "Apricot Kernel Oil", "Argan Oil", "Hazelnut Oil", "Pistachio Oil", "Jojoba Oil", "Cashew Cream", "Almond Cream"],
    "Mustard Oil": ["Oil", "Ghee", "Coconut Oil", "Sesame Oil", "Groundnut Oil", "Vegetable Oil", "Sunflower Oil", "Canola Oil", "Olive Oil", "Peanut Oil", "Safflower Oil", "Soybean Oil", "Butter", "Rice Bran Oil", "Walnut Oil", "Avocado Oil", "Almond Oil", "Clarified Butter", "Coconut Cream", "Lard", "Tallow", "Duck Fat", "Goose Fat", "Bacon Fat", "Rendered Beef Fat", "Rendered Chicken Fat", "Shortening", "Neem Oil", "Palm Oil", "Grapeseed Oil", "Macadamia Oil", "Apricot Kernel Oil", "Argan Oil", "Hazelnut Oil", "Pistachio Oil", "Jojoba Oil"],
    "Milk": ["Soy Milk", "Almond Milk", "Coconut Milk", "Cashew Milk", "Yogurt", "Curd", "Oat Milk", "Rice Milk", "Hemp Milk", "Flax Milk", "Pea Milk", "Hazelnut Milk", "Macadamia Milk", "Quinoa Milk", "Millet Milk", "Sunflower Seed Milk", "Pumpkin Seed Milk", "Sesame Seed Milk", "Walnut Milk", "Pecan Milk", "Pistachio Milk", "Chestnut Milk", "Chia Seed Milk", "Buckwheat Milk", "Amaranth Milk", "Milk Powder + Water", "Evaporated Milk", "Condensed Milk", "Cream + Water", "Buttermilk", "Greek Yogurt", "Sour Cream", "Coconut Cream", "Cashew Cream", "Almond Cream", "Date Paste + Water", "Banana Puree + Water", "Avocado Puree + Water", "Silken Tofu"],
    "Soy Milk": ["Milk", "Almond Milk", "Coconut Milk", "Cashew Milk", "Oat Milk", "Rice Milk", "Hemp Milk", "Flax Milk", "Pea Milk", "Hazelnut Milk", "Macadamia Milk", "Quinoa Milk", "Millet Milk", "Sunflower Seed Milk", "Pumpkin Seed Milk", "Sesame Seed Milk", "Walnut Milk", "Pecan Milk", "Pistachio Milk", "Chestnut Milk", "Chia Seed Milk", "Buckwheat Milk", "Amaranth Milk", "Yogurt", "Curd", "Greek Yogurt", "Buttermilk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Silken Tofu", "Cream + Water", "Evaporated Milk", "Condensed Milk", "Date Paste + Water", "Banana Puree"],
    "Almond Milk": ["Milk", "Soy Milk", "Coconut Milk", "Cashew Milk", "Oat Milk", "Rice Milk", "Hemp Milk", "Flax Milk", "Pea Milk", "Hazelnut Milk", "Macadamia Milk", "Quinoa Milk", "Millet Milk", "Sunflower Seed Milk", "Pumpkin Seed Milk", "Sesame Seed Milk", "Walnut Milk", "Pecan Milk", "Pistachio Milk", "Chestnut Milk", "Chia Seed Milk", "Buckwheat Milk", "Amaranth Milk", "Yogurt", "Curd", "Greek Yogurt", "Buttermilk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Silken Tofu", "Cream + Water", "Evaporated Milk", "Water + Ground Almonds"],
    "Coconut Milk": ["Milk", "Soy Milk", "Almond Milk", "Cashew Milk", "Oat Milk", "Rice Milk", "Hemp Milk", "Flax Milk", "Pea Milk", "Hazelnut Milk", "Macadamia Milk", "Coconut Cream", "Yogurt", "Curd", "Greek Yogurt", "Buttermilk", "Cashew Cream", "Almond Cream", "Cream + Water", "Heavy Cream + Water", "Evaporated Milk", "Condensed Milk + Water", "Silken Tofu", "Cream", "Crème Fraîche"],
    "Cashew Milk": ["Milk", "Soy Milk", "Almond Milk", "Coconut Milk", "Oat Milk", "Rice Milk", "Hemp Milk", "Flax Milk", "Pea Milk", "Hazelnut Milk", "Macadamia Milk", "Yogurt", "Curd", "Greek Yogurt", "Buttermilk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Cream + Water", "Evaporated Milk", "Silken Tofu"],
    "Yogurt": ["Curd", "Greek Yogurt", "Buttermilk", "Sour Cream", "Cream", "Crème Fraîche", "Quark", "Milk", "Soy Milk", "Almond Milk", "Coconut Milk", "Cashew Milk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Silken Tofu", "Cottage Cheese", "Ricotta", "Paneer + Water", "Mayonnaise", "Whey", "Kefir"],
    "Curd": ["Yogurt", "Greek Yogurt", "Buttermilk", "Sour Cream", "Cream", "Crème Fraîche", "Milk", "Soy Milk", "Almond Milk", "Coconut Milk", "Cashew Milk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Silken Tofu", "Cottage Cheese", "Ricotta", "Paneer + Water", "Mayonnaise", "Whey", "Kefir", "Quark"],
    "Buttermilk": ["Yogurt", "Curd", "Greek Yogurt", "Sour Cream", "Cream", "Milk + Lemon Juice", "Milk + Vinegar", "Crème Fraîche", "Milk + Apple Cider Vinegar", "Cottage Cheese + Milk", "Coconut Cream", "Cashew Cream", "Almond Cream", "Silken Tofu", "Ricotta + Milk", "Paneer + Water"],
    "Sugar": ["Jaggery", "Honey", "Brown Sugar", "Maple Syrup", "Date Syrup", "Molasses", "Coconut Sugar", "Palm Sugar", "Stevia", "Monk Fruit", "Agave Nectar", "Brown Rice Syrup", "Barley Malt Syrup", "Corn Syrup", "Glucose Syrup", "Glucose Powder", "Fructose", "Lactose", "Maltose", "Sucrose", "High Fructose Corn Syrup", "White Grape Juice Concentrate", "Apple Juice Concentrate", "Banana Puree", "Applesauce", "Dates (ground)", "Raisins (ground)", "Prunes (ground)", "Date Paste", "Carob Powder", "Unsweetened Applesauce"],
    "Jaggery": ["Sugar", "Honey", "Brown Sugar", "Maple Syrup", "Date Syrup", "Molasses", "Coconut Sugar", "Palm Sugar", "Stevia", "Monk Fruit", "Agave Nectar", "Brown Rice Syrup", "Barley Malt Syrup", "Dates (ground)", "Date Paste", "Raisins (ground)", "Prunes (ground)", "Banana Puree", "Applesauce", "Corn Syrup"],
    "Honey": ["Sugar", "Jaggery", "Maple Syrup", "Date Syrup", "Agave Nectar", "Brown Sugar", "Molasses", "Brown Rice Syrup", "Barley Malt Syrup", "Corn Syrup", "Coconut Sugar", "Palm Sugar", "Stevia", "Monk Fruit", "Dates (ground)", "Date Paste", "Raisins (ground)", "Applesauce", "Banana Puree"],
    "Brown Sugar": ["Sugar", "Jaggery", "Honey", "Maple Syrup", "Molasses", "Coconut Sugar", "Palm Sugar", "Date Syrup", "Agave Nectar", "Brown Rice Syrup", "Barley Malt Syrup", "Corn Syrup", "Dates (ground)", "Date Paste"],
    "Cashews": ["Almonds", "Peanuts", "Walnuts", "Pecans", "Sunflower Seeds", "Pumpkin Seeds", "Pine Nuts", "Macadamia Nuts", "Hazelnuts", "Brazil Nuts", "Pistachios", "Flax Seeds", "Chia Seeds", "Sesame Seeds", "Poppy Seeds", "Hemp Seeds", "Watermelon Seeds", "Musk Melon Seeds", "Pumpkin Kernel", "Coconut Flakes", "Tahini", "Almond Butter", "Peanut Butter", "Sunflower Seed Butter", "Tahini Paste"],
    "Almonds": ["Cashews", "Peanuts", "Walnuts", "Pecans", "Sunflower Seeds", "Pumpkin Seeds", "Pine Nuts", "Macadamia Nuts", "Hazelnuts", "Brazil Nuts", "Pistachios", "Flax Seeds", "Chia Seeds", "Sesame Seeds", "Hemp Seeds", "Coconut Flakes", "Tahini", "Almond Butter", "Peanut Butter", "Sunflower Seed Butter"],
    "Peanuts": ["Cashews", "Almonds", "Walnuts", "Pecans", "Sunflower Seeds", "Pumpkin Seeds", "Peanut Butter", "Tahini", "Sesame Seeds", "Pine Nuts", "Macadamia Nuts", "Hazelnuts", "Brazil Nuts", "Pistachios", "Flax Seeds", "Chia Seeds"],
    "Cream": ["Yogurt", "Sour Cream", "Coconut Cream", "Cashew Paste", "Greek Yogurt", "Curd", "Buttermilk", "Crème Fraîche", "Quark", "Whipped Cream", "Mascarpone", "Ricotta", "Cottage Cheese", "Paneer", "Silken Tofu", "Coconut Milk", "Cashew Milk", "Almond Milk"],
    "Sour Cream": ["Cream", "Yogurt", "Greek Yogurt", "Coconut Cream", "Crème Fraîche", "Curd", "Buttermilk", "Quark", "Cottage Cheese + Milk", "Ricotta + Milk", "Paneer + Milk", "Mayonnaise", "Whey + Cream"],
    "Coconut Cream": ["Cream", "Sour Cream", "Yogurt", "Cashew Paste", "Greek Yogurt", "Curd", "Buttermilk", "Crème Fraîche", "Coconut Milk", "Mascarpone", "Ricotta", "Cottage Cheese", "Paneer"],
    "Paneer": ["Tofu", "Cottage Cheese", "Feta Cheese", "Halloumi", "Ricotta", "Mozzarella", "Feta", "Queso Fresco", "Queso Blanco", "Silken Tofu", "Extra Firm Tofu", "Tempeh", "Seitan", "Mushroom", "Chickpea"],
    "Tofu": ["Paneer", "Cottage Cheese", "Tempeh", "Silken Tofu", "Extra Firm Tofu", "Feta Cheese", "Ricotta", "Halloumi", "Mozzarella", "Mushroom", "Seitan", "Chickpea", "Lentil", "Bean"],
    "Cottage Cheese": ["Paneer", "Feta Cheese", "Ricotta", "Tofu", "Halloumi", "Mozzarella", "Queso Fresco", "Mascarpone", "Crème Fraîche", "Tempeh", "Seitan"],
    "Garam Masala": ["Curry Powder", "Mixed Spices", "Cinnamon + Cloves + Cardamom", "Ginger + Cinnamon + Cloves", "Turmeric + Cinnamon + Cloves", "Cumin + Cinnamon + Cloves", "Fennel + Cinnamon + Cloves", "Anise + Cinnamon + Cloves", "Cinnamon + Nutmeg + Cloves", "Cinnamon + Black Pepper + Cloves", "Five Spice Powder", "Chinese Five Spice", "Allspice", "Nutmeg", "Cinnamon", "Cloves"],
    "Curry Powder": ["Garam Masala", "Mixed Spices", "Turmeric + Cumin", "Turmeric + Coriander", "Chili Powder + Turmeric", "Paprika + Turmeric", "Ginger Powder + Turmeric", "Turmeric + Cinnamon", "Turmeric + Fenugreek", "Turmeric + Asafetida", "Chaat Masala", "Chole Bhature Masala", "Sambar Powder"],
    "Turmeric": ["Curry Powder", "Mustard Seed Powder", "Ginger", "Saffron", "Paprika", "Chili Powder", "Cumin Powder", "Coriander Powder", "Fenugreek Powder", "Asafetida"],
    "Cumin": ["Coriander", "Fennel Seeds", "Anise Seeds", "Caraway Seeds", "Black Cumin", "Cumin Powder"],
    "Coriander": ["Cumin", "Fennel Seeds", "Anise Seeds", "Cilantro", "Parsley", "Caraway Seeds", "Black Cumin"],
    "Fennel Seeds": ["Cumin", "Coriander", "Anise", "Caraway Seeds", "Black Cumin", "Dill Seeds"],
    "Chili Powder": ["Cayenne Pepper", "Red Pepper Flakes", "Fresh Green Chili", "Fresh Red Chili", "Paprika", "Kashmiri Chili Powder", "Thai Chili Powder", "Black Pepper", "White Pepper"],
    "Green Chili": ["Red Chili", "Jalapeño", "Serrano Pepper", "Thai Green Chili", "Bird's Eye Chili", "Chili Powder", "Cayenne Pepper", "Habanero", "Fresh Ginger"],
    "Green Chilli": ["Green Chili", "Jalapeño", "Serrano Pepper", "Thai Green Chili", "Bird's Eye Chili", "Chili Powder", "Cayenne Pepper", "Habanero"],
    "Green Chillies": ["Green Chili", "Jalapeño", "Serrano Pepper", "Thai Green Chili", "Bird's Eye Chili", "Chili Powder", "Cayenne Pepper", "Habanero"],
    "Sesame Oil": ["Mustard Oil", "Coconut Oil", "Groundnut Oil", "Peanut Oil", "Vegetable Oil", "Oil", "Sunflower Oil", "Canola Oil"],
    "Groundnut Oil": ["Sesame Oil", "Mustard Oil", "Coconut Oil", "Peanut Oil", "Vegetable Oil", "Sunflower Oil", "Canola Oil", "Oil"],
    "Rice": ["Quinoa", "Millet", "Buckwheat", "Oats", "Barley", "Wheat", "Farro", "Brown Rice", "White Rice", "Basmati Rice", "Jasmine Rice", "Arborio Rice", "Risotto Rice", "Short Grain Rice", "Ragi", "Amaranth", "Teff", "Sorghum", "Wild Rice", "Black Rice", "Red Rice", "Parboiled Rice"],
    "Wheat": ["Rice", "Barley", "Oats", "Ragi", "Millet", "Quinoa", "Buckwheat", "Sorghum", "Maize", "Farro", "Spelt", "Kamut", "Einkorn", "Bulgur", "Couscous"],
    "Puffed Rice": ["Murmura", "Kurmura", "Mamra", "Rice Puffs", "Popped Rice", "Poha (flattened rice)", "Flattened Rice", "Rice Flakes", "Cornflakes (unsweetened)", "Quinoa Puffs", "Amaranth Puffs", "Millet Puffs", "Popped Sorghum", "Phool Makhana (Foxnuts)", "Makhana", "Rice Cakes (crumbled)", "Puffed Wheat", "Puffed Barley"],
    "Murmura": ["Puffed Rice", "Kurmura", "Mamra", "Rice Puffs", "Poha (flattened rice)", "Flattened Rice", "Rice Flakes", "Cornflakes (unsweetened)", "Quinoa Puffs", "Amaranth Puffs", "Millet Puffs", "Popped Sorghum", "Phool Makhana (Foxnuts)", "Makhana", "Rice Cakes (crumbled)"],
    "Poha": ["Flattened Rice", "Rice Flakes", "Puffed Rice", "Murmura", "Beaten Rice", "Cornflakes (unsweetened)", "Oats (quick)", "Broken Wheat (Dalia)", "Rice Rava", "Maize Rava"],
    "Semolina": ["Rava", "Sooji", "Broken Wheat (Dalia)", "Rice Rava", "Maize Rava", "Cornmeal", "Oats (ground)", "Besan + Rice Flour", "All-purpose Flour", "Whole Wheat Flour"],
    "Rava": ["Sooji", "Semolina", "Broken Wheat (Dalia)", "Rice Rava", "Maize Rava", "Cornmeal", "Oats (ground)", "Besan + Rice Flour"],
    "Sooji": ["Rava", "Semolina", "Broken Wheat (Dalia)", "Rice Rava", "Maize Rava", "Cornmeal", "Oats (ground)", "Besan + Rice Flour"],
    "Mustard Seeds": ["Brown Mustard Seeds", "Yellow Mustard Seeds", "Black Mustard Seeds", "Mustard Powder", "Cumin Seeds", "Nigella Seeds (Kalonji)", "Fennel Seeds", "Fenugreek Seeds", "Carom Seeds (Ajwain)", "Celery Seeds", "Poppy Seeds"],
    "Rai": ["Mustard Seeds", "Brown Mustard Seeds", "Yellow Mustard Seeds", "Black Mustard Seeds"],
    "Tempering Mustard Seeds": ["Mustard Seeds", "Rai", "Cumin Seeds", "Nigella Seeds (Kalonji)", "Fennel Seeds"],
    "Curry Leaves": ["Kaffir Lime Leaves", "Lime Zest + Basil", "Cilantro Stems", "Coriander Leaves", "Bay Leaf + Lime Zest", "Lemon Zest", "Thai Basil", "Mint Leaves", "Curry Powder (pinch)"],
    "Curry Leaf": ["Curry Leaves", "Kaffir Lime Leaves", "Lime Zest + Basil", "Cilantro Stems"],
    "Cilantro": ["Coriander Leaves", "Parsley", "Mint Leaves", "Celery Leaves", "Green Onion Tops"],
    "Coriander Leaves": ["Cilantro", "Parsley", "Mint Leaves", "Celery Leaves"],
    "Urad Dal": ["Chana Dal", "Toor Dal", "Moong Dal", "Masoor Dal", "Peanuts", "Chickpeas (split)", "Lentils (red)", "Lentils (yellow)", "Black Gram (whole)", "Green Gram"],
    "Chana Dal": ["Urad Dal", "Toor Dal", "Moong Dal", "Masoor Dal", "Peanuts", "Chickpeas", "Lentils"],
    "Toor Dal": ["Chana Dal", "Moong Dal", "Masoor Dal", "Urad Dal", "Split Peas"],
    "Moong Dal": ["Chana Dal", "Toor Dal", "Masoor Dal", "Urad Dal", "Split Peas"],
    "Asafoetida": ["Hing", "Garlic Powder", "Onion Powder", "Leeks (tiny)", "Shallots (tiny)", "Garlic (tiny)"],
    "Hing": ["Asafoetida", "Garlic Powder", "Onion Powder"],
    "Sesame Oil": ["Mustard Oil", "Coconut Oil", "Groundnut Oil", "Peanut Oil", "Vegetable Oil", "Oil", "Sunflower Oil", "Canola Oil"],
    "Groundnut Oil": ["Sesame Oil", "Mustard Oil", "Coconut Oil", "Peanut Oil", "Vegetable Oil", "Sunflower Oil", "Canola Oil", "Oil"],
    "Lemon": ["Lime", "Vinegar", "Tamarind Paste", "Lemon Juice", "Citric Acid", "Sour Orange", "Blood Orange", "Pomegranate Juice", "Apple Cider Vinegar", "White Vinegar", "Rice Vinegar", "Malt Vinegar", "Wine Vinegar", "Amchur (dried mango powder)"],
    "Lime": ["Lemon", "Vinegar", "Orange", "Sour Orange", "Pomegranate Juice", "Apple Cider Vinegar", "White Vinegar", "Rice Vinegar", "Citric Acid", "Tamarind Paste"],
    "Vinegar": ["Lemon", "Lime", "Tamarind Paste", "Apple Cider Vinegar", "White Vinegar", "Rice Vinegar", "Malt Vinegar", "Wine Vinegar", "Balsamic Vinegar", "Citric Acid", "Pomegranate Juice"],
    "Tamarind": ["Lemon", "Lime", "Vinegar", "Tamarind Paste", "Pomegranate Juice", "Amchur (dried mango powder)", "Mango Powder"],
    "Egg": ["Cornstarch + Water", "Flax Seeds + Water", "Banana", "Applesauce", "Silken Tofu", "Aquafaba", "Baking Soda + Vinegar", "Yogurt", "Buttermilk", "Chia Seeds + Water", "Ground Flax + Water", "Arrowroot Powder + Water"],
    "Chicken": ["Tofu", "Paneer", "Mushroom", "Seitan", "Tempeh", "Chickpea", "Lentil", "Bean", "Turkey", "Fish", "Shrimp", "Cottage Cheese", "Jackfruit", "Plant-based Meat", "Beyond Meat", "Impossible Meat"],
    "Beef": ["Lamb", "Goat Meat", "Plant-based Meat", "Mushroom", "Tofu", "Paneer", "Tempeh", "Seitan", "Jackfruit", "Chickpea", "Lentil", "Pork", "Venison", "Turkey", "Fish"],
    "Fish": ["Shrimp", "Tofu", "Paneer", "Mushroom", "Salmon", "Cod", "Tilapia", "Pomfret", "Kingfish", "Mackerel", "Sardine", "Tuna", "Crab", "Lobster", "Squid", "Octopus"],
    "Garlic": ["Garlic Powder", "Garlic Salt", "Onion", "Shallots", "Asafetida", "Ginger", "Leeks", "Chives", "Scallions", "Garlic Paste"],
    "Ginger": ["Ginger Powder", "Ginger Paste", "Turmeric", "Fresh Ginger Root", "Garlic", "Galangal", "Wasabi", "Horseradish", "Lemongrass"],
    "Onion": ["Shallots", "Leeks", "Garlic", "Scallions", "Chives", "Spring Onion", "White Onion", "Red Onion", "Yellow Onion", "Sweet Onion", "Asafetida + Garlic"],
    "Tomato": ["Tomato Paste", "Red Pepper", "Tamarind", "Tomato Puree", "Tomato Powder", "Tomato Sauce", "Canned Tomato", "Red Pepper Paste", "Pumpkin Puree", "Beet Puree"],
    "Tomato Paste": ["Tomato", "Red Pepper Paste", "Tomato Powder", "Tomato Sauce", "Tomato Puree", "Canned Tomato", "Red Pepper", "Pumpkin Puree", "Sun-dried Tomato", "Tomato Concentrate"]
}

def get_substitution_suggestions(ingredient_name):
    """Get substitution suggestions for a given ingredient"""
    # Try exact match first (case-insensitive)
    for key in SUBSTITUTION_RULES:
        if key.lower() == ingredient_name.lower():
            return SUBSTITUTION_RULES[key]
    # Try partial match
    lower_ing = ingredient_name.lower()
    for key in SUBSTITUTION_RULES:
        if lower_ing in key.lower() or key.lower() in lower_ing:
            return SUBSTITUTION_RULES[key]
    return []

def parse_ingredient_string(ing_str):
    """
    Robust token-based parser for ingredient strings. Handles cases where qty/unit
    appear anywhere (e.g. 'Puffed rice 6 cup', 'Ginger - grated 1 G', 'cups 6 Puffed rice').
    Returns: {'name': str, 'qty': float or '', 'unit': str}
    """
    if not ing_str or not isinstance(ing_str, str):
        return {'name': '', 'qty': '', 'unit': ''}

    s = re.sub(r'[(),]', ' ', ing_str).strip()
    if not s:
        return {'name': '', 'qty': '', 'unit': ''}

    tokens = re.split(r'\s+', s)
    units = ['kg','g','mg','lb','oz','cup','cups','tbsp','tbs','tsp','ml','l','litre','liter','piece','pieces','pinch','dash','handful','clove','cloves','leaf','leaves','stick','sticks','strand','strands','inch','cm','mm']
    unit_set = set(u.lower() for u in units)

    qty = ''
    unit = ''
    qty_idx = -1
    unit_idx = -1

    num_re = re.compile(r'^[0-9]+(?:[\./][0-9]+)?$')
    attached_re = re.compile(r'^([0-9]+(?:[\./][0-9]+)?)([a-zA-Z]+)$')

    # First pass: find numeric token or attached token
    for i, tk in enumerate(tokens):
        if num_re.match(tk):
            qty = tk; qty_idx = i
            # check next token for unit
            if i + 1 < len(tokens) and tokens[i+1].lower() in unit_set:
                unit = tokens[i+1].lower(); unit_idx = i+1
            break
        m = attached_re.match(tk)
        if m:
            qty = m.group(1); unit = m.group(2).lower(); qty_idx = i; unit_idx = i; break
        if tk.lower() in unit_set:
            # unit present; check prev or next token for qty
            if i - 1 >= 0 and num_re.match(tokens[i-1]):
                qty = tokens[i-1]; qty_idx = i-1; unit = tk.lower(); unit_idx = i; break
            if i + 1 < len(tokens) and num_re.match(tokens[i+1]):
                qty = tokens[i+1]; qty_idx = i+1; unit = tk.lower(); unit_idx = i; break

    # If not found, try attaching uppercase single-letter units like 'G' or 'g'
    if not qty:
        for i, tk in enumerate(tokens):
            m = attached_re.match(tk)
            if m:
                qty = m.group(1); unit = m.group(2).lower(); qty_idx = i; unit_idx = i; break

    # Build name excluding qty/unit tokens and stray 's'
    name_tokens = []
    for i, tk in enumerate(tokens):
        if i == qty_idx or i == unit_idx:
            continue
        if re.match(r'^[-:\/]$', tk):
            continue
        if re.match(r'^s\.?$', tk, re.IGNORECASE):
            continue
        name_tokens.append(tk)

    name = ' '.join(name_tokens).strip()

    # parse qty number
    qty_val = ''
    if qty:
        try:
            if '/' in qty:
                p = qty.split('/')
                qty_val = float(p[0]) / float(p[1]) if float(p[1]) != 0 else qty
            else:
                qty_val = float(qty)
        except Exception:
            qty_val = qty

    return {'name': name or s, 'qty': qty_val, 'unit': unit or ''}

def _csv_exact_lookup(csv_path: str, name_lower: str):
    if not os.path.exists(csv_path):
        return None
    try:
        with open(csv_path, 'r', encoding='utf-8') as f:
            reader = csv.DictReader(f)
            for row in reader:
                rn = (row.get('RecipeName') or '').strip()
                if rn.lower() == name_lower:
                    return {
                        "name": rn,
                        "ingredients": row.get('Ingredients', ''),
                        "instructions": row.get('Instructions', '')
                    }
    except Exception as e:
        print('CSV read error:', csv_path, str(e))
    return None

def _admin_csv_path():
    return os.path.join(os.path.dirname(__file__), '..', 'training', 'adminrecipe.csv')

def _base_csv_path():
    return os.path.join(os.path.dirname(__file__), '..', 'training', 'IndianRecipes_English.csv')

def _ensure_admin_csv_header():
    path = _admin_csv_path()
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8', newline='') as f:
            w = csv.writer(f)
            w.writerow(['RecipeName','Ingredients','Instructions'])


# Recipes
@app.route('/api/recipes', methods=['GET'])
def get_all_recipes():
    recs = list(recipes_collection.find({}, {"_id":0}))
    out = []
    for r in recs:
        out.append({
            "id": to_recipe_id(r.get("name","")),
            "name": r.get("name",""),
            "title": r.get("name",""),
            "cuisine": r.get("cuisine",""),
            "time": str(r.get("time","")),
            "img": r.get("img",""),
            "ingredients": r.get("ingredients",[]),
            "basic_ingredients": r.get("basic_ingredients",[]),
            "steps": r.get("steps",[]),
            "alternatives": r.get("alternatives",[]),
            "base_servings": r.get("base_servings",2),
            "ingredient_quantities": r.get("ingredient_quantities",{})
        })
    return jsonify(out)

@app.route('/api/recipes/<recipe_id>', methods=['GET'])
def get_recipe(recipe_id):
    recipe_name = from_recipe_id(recipe_id)
    r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})

    # If not found in main collection, try admin_dishes
    if not r:
        admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})
        if not admin_dish:
            admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})
        if admin_dish:
            ing_objs = [parse_ingredient_string(i) for i in (admin_dish.get('ingredients') or '').split(',') if i.strip()]
            steps = admin_dish.get('steps') or [s.strip() for s in re.split(r'\.|\n', (admin_dish.get('instructions') or '')) if s.strip()]
            r = {
                "name": admin_dish.get('name'),
                "cuisine": 'Indian',
                "time": '',
                "img": admin_dish.get('photo', ''),
                "ingredients": ing_objs,
                "basic_ingredients": [],
                "steps": steps,
                "alternatives": [],
                "base_servings": 2,
                "ingredient_quantities": {}
            }

    # Final normalized-match fallback: compare alphanumeric-only lowercased keys to handle punctuation/extra chars
    if not r:
        def _norm(x):
            return re.sub(r'[^a-z0-9]', '', (x or '').lower())
        key = _norm(recipe_id)
        # search recipes_collection
        for cand in recipes_collection.find({}, {"_id":0, "name":1, "ingredients":1, "basic_ingredients":1, "steps":1, "base_servings":1, "ingredient_quantities":1}):
            if _norm(cand.get('name','')) == key:
                r = cand; break
        # search admin_dishes
        if not r:
            for cand in db.admin_dishes.find({}, {"_id":0, "name":1, "ingredients":1, "ingredients_parsed":1, "instructions":1, "steps":1}):
                if _norm(cand.get('name','')) == key:
                    ing_objs = [parse_ingredient_string(i) for i in (cand.get('ingredients') or '').split(',') if i.strip()]
                    steps = cand.get('steps') or [s.strip() for s in re.split(r'\.|\n', (cand.get('instructions') or '')) if s.strip()]
                    r = {
                        'name': cand.get('name'), 'cuisine': 'Indian', 'time': '', 'img': cand.get('photo',''),
                        'ingredients': ing_objs, 'basic_ingredients': [], 'steps': steps, 'alternatives': [], 'base_servings': 2, 'ingredient_quantities': {}
                    }
                    break

    if not r: return jsonify({"error":"Recipe not found"}), 404
    return jsonify({
        "id": to_recipe_id(r.get("name","")),
        "name": r.get("name",""),
        "title": r.get("name",""),
        "cuisine": r.get("cuisine",""),
        "time": str(r.get("time","")),
        "img": r.get("img",""),
        "ingredients": r.get("ingredients",[]),
        "basic_ingredients": r.get("basic_ingredients",[]),
        "steps": r.get("steps",[]),
        "alternatives": r.get("alternatives",[]),
        "base_servings": r.get("base_servings",2),
        "ingredient_quantities": r.get("ingredient_quantities",{})
    })

@app.route('/api/recipe/<name>', methods=['GET'])
def get_recipe_by_name(name):
    from_slug = name.replace('-', ' ').title()
    r = recipes_collection.find_one({"name": {"$regex": f"^{name}$", "$options":"i"}}, {"_id":0}) or \
        recipes_collection.find_one({"name": from_slug}, {"_id":0})
    if not r: return jsonify({"error":"Recipe not found"}), 404

    return jsonify({
        "id": (r.get("name","").lower().replace(' ','-')),
        "name": r.get("name",""),
        "cuisine": r.get("cuisine",""),
        "time": r.get("time",""),
        "ingredients": r.get("ingredients",[]),
        "basic_ingredients": r.get("basic_ingredients",[]),
        "steps": r.get("steps",[]),
        "img": r.get("img",""),
        "base_servings": r.get("base_servings",2),
        "ingredient_quantities": r.get("ingredient_quantities",{}),
        "alternatives": r.get("alternatives",[])
    })

@app.route('/api/recipes/<recipe_id>/scale', methods=['POST'])
def scale_recipe(recipe_id):
    data = request.get_json() or {}
    servings = int(data.get("servings",0))
    if servings<1 or servings>10: return jsonify(error="Servings must be between 1 and 10"), 400

    # Try to find recipe in main collection first (case-insensitive by name)
    recipe_name = from_recipe_id(recipe_id)
    r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})

    # If not found, try to find by ID pattern match
    if not r:
        r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})

    # If still not found, try admin dishes collection
    if not r:
        admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})
        if not admin_dish:
            admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})
        if admin_dish:
            # Convert admin dish format to recipe format with parsed ingredients
            ing_objs = [parse_ingredient_string(i) for i in (admin_dish.get('ingredients') or '').split(',') if i.strip()]
            steps = admin_dish.get('steps') or [s.strip() for s in re.split(r'\.|\n', (admin_dish.get('instructions') or '')) if s.strip()]
            r = {
                'name': admin_dish.get('name'),
                'ingredients': ing_objs,
                'basic_ingredients': [],
                'steps': steps,
                'base_servings': 2,
                'ingredient_quantities': {}
            }

    # Final normalized-match fallback: compare alphanumeric-only lowercased keys to handle punctuation/extra chars
    if not r:
        def _norm(x):
            return re.sub(r'[^a-z0-9]', '', (x or '').lower())
        key = _norm(recipe_id)
        # search recipes_collection
        for cand in recipes_collection.find({}, {"_id":0, "name":1, "ingredients":1, "basic_ingredients":1, "steps":1, "base_servings":1, "ingredient_quantities":1}):
            if _norm(cand.get('name','')) == key:
                r = cand; break
        # search admin_dishes
        if not r:
            for cand in db.admin_dishes.find({}, {"_id":0, "name":1, "ingredients":1, "ingredients_parsed":1, "instructions":1, "steps":1}):
                if _norm(cand.get('name','')) == key:
                    ing_objs = [parse_ingredient_string(i) for i in (cand.get('ingredients') or '').split(',') if i.strip()]
                    steps = cand.get('steps') or [s.strip() for s in re.split(r'\.|\n', (cand.get('instructions') or '')) if s.strip()]
                    r = {
                        'name': cand.get('name'), 'ingredients': ing_objs, 'basic_ingredients': [], 'steps': steps, 'base_servings': 2, 'ingredient_quantities': {}
                    }
                    break

    if not r: return jsonify(error="Recipe not found"), 404

    base=max(1,int(r.get("base_servings",2))); factor=servings/base

    def scale_with_intelligence(items):
        """Scale ingredients intelligently based on ingredient type detection"""
        out=[]
        for ing in items or []:
            qty=ing.get("qty",0)
            unit=ing.get("unit","")
            ing_name=ing.get("name","").lower()

            # Get category from ingredient name
            category = get_ingredient_category(ing_name)

            if isinstance(qty, (int, float)) and qty:
                # Use dynamic scaling based on ingredient type
                new_qty, new_unit = scale_ingredient_dynamically(qty, unit, factor, category, ing_name)
            else:
                new_qty = qty
                new_unit = unit

            out.append({"name":ing.get("name"),"qty":new_qty,"unit":new_unit})
        return out

    return jsonify({
        "name": r.get("name"), "servings": servings, "base_servings": base,
        "factor": factor, "ingredients": scale_with_intelligence(r.get("ingredients",[])),
        "basic_ingredients": scale_with_intelligence(r.get("basic_ingredients",[])),
        "ingredient_quantities": r.get("ingredient_quantities",{})
    })

@app.route('/api/recipes/<recipe_id>/substitutions', methods=['POST'])
def get_recipe_substitutions(recipe_id):
    """Get substitution suggestions for all ingredients in a recipe"""
    data = request.get_json() or {}
    missing_ingredients = data.get("missing_ingredients", [])

    # Try to find recipe in main collection first (case-insensitive by name)
    recipe_name = from_recipe_id(recipe_id)
    r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})

    # If not found, try to find by ID pattern match
    if not r:
        r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})

    # If still not found, try admin dishes collection
    if not r:
        admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})
        if not admin_dish:
            admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})
        if admin_dish:
            # Convert admin dish format to recipe format with parsed ingredients
            ing_objs = [parse_ingredient_string(i) for i in (admin_dish.get('ingredients') or '').split(',') if i.strip()]
            steps = admin_dish.get('steps') or [s.strip() for s in re.split(r'\.|\n', (admin_dish.get('instructions') or '')) if s.strip()]
            r = {
                'name': admin_dish.get('name'),
                'ingredients': ing_objs,
                'basic_ingredients': [],
                'steps': steps,
                'base_servings': 2,
                'ingredient_quantities': {}
            }

    # Final normalized-match fallback: compare alphanumeric-only lowercased keys to handle punctuation/extra chars
    if not r:
        def _norm(x):
            return re.sub(r'[^a-z0-9]', '', (x or '').lower())
        key = _norm(recipe_id)
        # search recipes_collection
        for cand in recipes_collection.find({}, {"_id":0, "name":1, "ingredients":1, "basic_ingredients":1, "steps":1, "base_servings":1, "ingredient_quantities":1}):
            if _norm(cand.get('name','')) == key:
                r = cand; break
        # search admin_dishes
        if not r:
            for cand in db.admin_dishes.find({}, {"_id":0, "name":1, "ingredients":1, "ingredients_parsed":1, "instructions":1, "steps":1}):
                if _norm(cand.get('name','')) == key:
                    ing_objs = [parse_ingredient_string(i) for i in (cand.get('ingredients') or '').split(',') if i.strip()]
                    steps = cand.get('steps') or [s.strip() for s in re.split(r'\.|\n', (cand.get('instructions') or '')) if s.strip()]
                    r = {
                        'name': cand.get('name'), 'ingredients': ing_objs, 'basic_ingredients': [], 'steps': steps, 'base_servings': 2, 'ingredient_quantities': {}
                    }
                    break

    if not r: return jsonify(error="Recipe not found"), 404

    all_ingredients = (r.get("ingredients", []) or []) + (r.get("basic_ingredients", []) or [])
    substitution_map = {}

    for ing in all_ingredients:
        ing_name = ing.get("name", "").strip()
        if ing_name:
            subs = get_substitution_suggestions(ing_name)
            if subs:
                substitution_map[ing_name] = subs

    return jsonify({
        "name": r.get("name"),
        "substitutions": substitution_map,
        "all_ingredients": [i.get("name", "") for i in all_ingredients if i.get("name")]
    })

# User Preferences: salt & spice adjustments
@app.route('/api/user/preferences/<recipe_id>', methods=['GET'])
def get_user_preferences(recipe_id):
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email required"}), 401
    pref=user_preferences.find_one({"user":user,"recipe_id":recipe_id},{"_id":0})
    if not pref: return jsonify({"salt":0,"spice":0})
    return jsonify({"salt":pref.get("salt",0),"spice":pref.get("spice",0)})

@app.route('/api/user/preferences/<recipe_id>', methods=['POST'])
def set_user_preferences(recipe_id):
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email required"}), 401
    data=request.get_json() or {}
    salt=data.get("salt",0); spice=data.get("spice",0)
    user_preferences.update_one({"user":user,"recipe_id":recipe_id},{"$set":{"user":user,"recipe_id":recipe_id,"salt":salt,"spice":spice,"updated_at":datetime.datetime.now(datetime.timezone.utc)}},upsert=True)
    return jsonify({"success":True})

@app.route('/api/cooking-feedback/<recipe_id>', methods=['POST'])
def submit_cooking_feedback(recipe_id):
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email required"}), 401
    data=request.get_json() or {}
    fb={
        "user":user,"recipe_id":recipe_id,
        "salt":data.get("salt",0),"spice":data.get("spice",0),
        "notes":data.get("notes",""),"rating":data.get("rating",0),
        "servings":data.get("servings",2),
        "created_at":datetime.datetime.now(datetime.timezone.utc)
    }
    cooking_feedback.insert_one(fb)

    # Auto-update preferences based on feedback
    if data.get("salt") or data.get("spice"):
        salt_adj=(data.get("salt",0))
        spice_adj=(data.get("spice",0))
        pref=user_preferences.find_one({"user":user,"recipe_id":recipe_id})
        new_salt=pref.get("salt",0)+salt_adj if pref else salt_adj
        new_spice=pref.get("spice",0)+spice_adj if pref else spice_adj
        user_preferences.update_one({"user":user,"recipe_id":recipe_id},{"$set":{"user":user,"recipe_id":recipe_id,"salt":new_salt,"spice":new_spice,"updated_at":datetime.datetime.now(datetime.timezone.utc)}},upsert=True)

    return jsonify({"success":True,"message":"Feedback recorded"})

@app.route('/api/recipes/<recipe_id>/ratings', methods=['GET'])
def get_recipe_ratings(recipe_id):
    feedbacks = list(cooking_feedback.find({"recipe_id": recipe_id}, {"_id": 0, "user": 1, "rating": 1, "notes": 1, "created_at": 1}).sort("created_at", -1))
    filtered = [f for f in feedbacks if f.get("rating", 0) > 0]
    return jsonify({"ratings": filtered, "total": len(filtered)})

@app.route('/api/recipes/<recipe_id>/avg-rating', methods=['GET'])
def get_recipe_avg_rating(recipe_id):
    feedbacks = list(cooking_feedback.find({"recipe_id": recipe_id}))
    ratings = [f.get("rating", 0) for f in feedbacks if f.get("rating", 0) > 0]
    if not ratings:
        return jsonify({"average": 0, "count": 0, "recipe_id": recipe_id})
    avg = sum(ratings) / len(ratings)
    return jsonify({"average": round(avg, 1), "count": len(ratings), "recipe_id": recipe_id})

@app.route('/api/recipes-by-rating', methods=['GET'])
def get_recipes_by_rating():
    limit = request.args.get('limit', 8, type=int)
    try:
        all_dishes = list(recipes_collection.find({}, {"_id": 0, "name": 1, "cuisine": 1, "img": 1}))
        all_admin = list(db.admin_dishes.find({}, {"_id": 0, "name": 1, "cuisine": 1, "photo": 1, "img": 1}))
        all_recipes = all_dishes + all_admin

        # Deduplicate by recipe name
        seen_names = set()
        unique_recipes = []
        for recipe in all_recipes:
            recipe_name = (recipe.get('name', '') or '').strip().lower()
            if recipe_name and recipe_name not in seen_names:
                seen_names.add(recipe_name)
                unique_recipes.append(recipe)

        recipe_ratings = []
        for recipe in unique_recipes:
            recipe_id = to_recipe_id(recipe.get('name', ''))
            feedbacks = list(cooking_feedback.find({"recipe_id": recipe_id}))
            ratings = [f.get("rating", 0) for f in feedbacks if f.get("rating", 0) > 0]
            if ratings:
                avg = sum(ratings) / len(ratings)
                recipe_ratings.append({
                    "id": recipe_id,
                    "name": recipe.get('name', ''),
                    "cuisine": recipe.get('cuisine', ''),
                    "img": recipe.get('img') or recipe.get('photo', ''),
                    "average_rating": round(avg, 1),
                    "rating_count": len(ratings)
                })

        sorted_recipes = sorted(recipe_ratings, key=lambda x: (-x['average_rating'], -x['rating_count']))
        return jsonify(sorted_recipes[:limit])
    except Exception as e:
        print(f"Error getting recipes by rating: {str(e)}")
        return jsonify([]), 200

# Voice: quick text dish search
@app.route('/api/voice', methods=['POST'])
def voice_command_text():
    try:
        data = request.get_json() or {}
        text = (data.get("text") or "").lower().strip()
        if not text: return jsonify({"response":"Please say a dish like 'how to make tea'"}), 400
        q = re.sub(r"^(how to make|make|recipe for|how do i make)\s+","",text).strip()
        recipe = recipes_collection.find_one({"name":{"$regex":q,"$options":"i"}},{"_id":0})
        if not recipe: return jsonify({"response":f"Sorry, I couldn't find a recipe for {q}"}), 404
        steps_preview = '. '.join((recipe.get("steps") or [])[:2])
        ing_names = [i.get("name","") for i in (recipe.get("ingredients") or [])][:4]
        response_text = f"Here's {recipe.get('name')}. You'll need {', '.join(ing_names)}. Step 1: {steps_preview or 'Start by preparing ingredients.'}"
        return jsonify({"response": response_text, "recipe":{"id": to_recipe_id(recipe.get('name','')), "name": recipe.get('name','')}})
    except Exception as e:
        print("voice_command_text error:", str(e))
        return jsonify({"response":"There was an error handling your request"}), 500

# ===== STT: local faster-whisper service =====

# Pantry matching using stored recipes + cook.py utilities
@app.route('/api/pantry/match', methods=['POST'])
def pantry_match():
    """Match a user's pantry ingredients to recipes.
    Request JSON: { "ingredients": ["tomato", "onion"], "threshold": 0.7, "top_n": 5 }
    """
    try:
        data_in = request.get_json() or {}
        raw_ings = data_in.get('ingredients') or []
        if not isinstance(raw_ings, list) or not raw_ings:
            return jsonify({"error": "ingredients list required"}), 400

        threshold = float(data_in.get('threshold', 0.7))
        top_n = int(data_in.get('top_n', 5))

        # Normalize pantry input -> set of names
        def _norm_name(s):
            if not s: return ''
            s = s.strip().lower()
            s = re.sub(r'[^a-z0-9\s]', ' ', s)
            s = re.sub(r'\s+', ' ', s).strip()
            return s

        pantry_names = set()
        for r in raw_ings:
            try:
                parsed = parse_ingredient_string(str(r))
                name = _norm_name(parsed.get('name') or parsed.get('name', ''))
            except Exception:
                name = _norm_name(str(r))
            if name:
                pantry_names.add(name)

        # Gather candidate recipes from DB
        candidates = []
        try:
            for r in recipes_collection.find({}, {"_id":0, "name":1, "ingredients":1, "basic_ingredients":1}):
                candidates.append(r)
        except Exception:
            pass
        try:
            for r in db.admin_dishes.find({}, {"_id":0, "name":1, "ingredients_parsed":1, "ingredients":1, "photo":1}):
                # normalize format to match main recipes
                cand = {"name": r.get('name'), "ingredients": r.get('ingredients'), "ingredients_parsed": r.get('ingredients_parsed')}
                candidates.append(cand)
        except Exception:
            pass

        # Helper to extract ingredient name set from a recipe doc
        def recipe_ingredient_set(recipe_doc):
            names = []
            # prefer parsed list if available
            if recipe_doc.get('ingredients_parsed'):
                for p in recipe_doc.get('ingredients_parsed'):
                    n = (p.get('name') or '') if isinstance(p, dict) else p
                    if n: names.append(n)
            else:
                # ingredients may be stored as list of dicts or csv string
                ing_field = recipe_doc.get('ingredients') or []
                if isinstance(ing_field, list):
                    for it in ing_field:
                        if isinstance(it, dict):
                            n = it.get('name','')
                        else:
                            n = str(it)
                        if n: names.append(n)
                else:
                    # string CSV-style
                    for it in str(ing_field).split(','):
                        if it.strip(): names.append(it.strip())
            # normalize
            normed = set()
            for n in names:
                try:
                    pn = parse_ingredient_string(n).get('name')
                except Exception:
                    pn = n
                nn = _norm_name(pn)
                if nn: normed.add(nn)
            return normed

        scored = []
        for doc in candidates:
            name = doc.get('name') or ''
            ing_set = recipe_ingredient_set(doc)
            if not ing_set: continue
            overlap = len(ing_set & pantry_names)
            score = overlap / float(len(ing_set)) if len(ing_set) > 0 else 0.0
            missing = sorted(list(ing_set - pantry_names))
            scored.append({"name": name, "score": score, "missing": missing, "ingredient_count": len(ing_set)})

        # Sort by score desc
        scored = sorted(scored, key=lambda x: x['score'], reverse=True)

        # Matches above threshold
        matches = [s for s in scored if s['score'] >= threshold]
        matches = matches[:top_n]

        # Build response entries with substitutions for missing ingredients
        out_matches = []
        for m in matches:
            subs_map = {}
            for miss in m['missing']:
                subs = get_substitution_suggestions(miss) or []
                subs_map[miss] = subs
            out_matches.append({"name": m['name'], "score": round(m['score'], 3), "missing": m['missing'], "substitutions": subs_map})

        # If no confident matches, include near-misses (top 5) and suggest fallback to Gemini
        use_gemini = False
        near_misses = []
        if not out_matches:
            use_gemini = True
            # include top 5 near misses with score < threshold
            near = [s for s in scored][:top_n]
            for n in near:
                subs_map = {}
                for miss in n['missing']:
                    subs_map[miss] = get_substitution_suggestions(miss) or []
                near_misses.append({"name": n['name'], "score": round(n['score'],3), "missing": n['missing'], "substitutions": subs_map})

        return jsonify({"matches": out_matches, "near_misses": near_misses, "use_gemini": use_gemini, "pantry_count": len(pantry_names)})
    except Exception as e:
        print('pantry_match error:', str(e))
        import traceback; traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/voice/stt', methods=['POST'])
@app.route('/api/stt', methods=['POST'])
def stt_local():
    if 'audio' not in request.files:
        return jsonify({"error":"audio file missing"}), 400
    file = request.files['audio']
    try:
        files = {
            "audio": (
                file.filename or 'input.webm',
                file.stream,
                file.mimetype or 'application/octet-stream'
            )
        }
        # Prefer small.en if available via env
        stt_url = os.getenv('LOCAL_STT_URL', 'http://127.0.0.1:9000/transcribe')
        r = requests.post(stt_url, files=files, timeout=120)
        if r.status_code != 200:
            return jsonify({"error":"local STT failed","detail": r.text}), 500
        return jsonify({"text": r.json().get("text","")})
    except Exception as e:
        return jsonify({"error":"local STT exception","detail": str(e)}), 500

# ===== TTS: edge-tts (free) =====
@app.route('/api/voice/tts', methods=['POST'])
@app.route('/api/tts', methods=['POST'])
def tts_edge():
    body = request.get_json() or {}
    text = (body.get("text") or "").strip()
    if not text:
        return jsonify({"error":"text required"}), 400
    try:
        import edge_tts
        voice = os.getenv("EDGE_TTS_VOICE", "en-IN-NeerjaNeural")
        tmpfile = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False).name
        async def run_edge():
            communicate = edge_tts.Communicate(text, voice=voice)
            await communicate.save(tmpfile)
        asyncio.run(run_edge())
        with open(tmpfile, "rb") as f:
            data = f.read()
        try: os.remove(tmpfile)
        except: pass
        return send_file(io.BytesIO(data), mimetype="audio/mpeg", as_attachment=False, download_name="tts.mp3")
    except Exception as e:
        return jsonify({"error":"edge-tts failed","detail": str(e)}), 500

# ===== Voice Coaching: step-by-step navigation =====
@app.route('/api/coach', methods=['POST'])
def coach():
    data = request.get_json() or {}
    recipe_id = (data.get('recipeId') or '').strip()
    command = (data.get('command') or '').strip().lower()
    user = (data.get('user') or '').strip()
    if not recipe_id:
        return jsonify({"error":"recipeId required"}), 400

    # Load recipe
    r = recipes_collection.find_one({"name": from_recipe_id(recipe_id)}, {"_id":0})
    if not r:
        # If not found in main collection, try admin_dishes (admin-published or CSV-based entries)
        admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(from_recipe_id(recipe_id))}$", "$options": "i"}}, {"_id":0})
        if admin_dish:
            steps = [s.strip() for s in re.split(r'\.|\n', (admin_dish.get('instructions') or '')) if s.strip()]
            r = {
                "name": admin_dish.get('name'),
                "steps": steps,
                "ingredients": admin_dish.get('ingredients_parsed') or [parse_ingredient_string(i) for i in (admin_dish.get('ingredients') or '').split(',') if i.strip()],
                "basic_ingredients": [],
                "base_servings": 2,
            }
        else:
            return jsonify({"error":"Recipe not found"}), 404
    steps = r.get('steps') or []

    # Store per-user+recipe session to persist step index
    sessions = db.coach_sessions
    key = {"user": user or 'guest', "recipe_id": recipe_id}
    sess = sessions.find_one(key) or {"user": user or 'guest', "recipe_id": recipe_id, "idx": 0}

    if command in ('init','start','reset'):
        sess['idx'] = 0
    elif command in ('next','continue','proceed','done'):
        if steps:
            sess['idx'] = min(sess.get('idx',0) + 1, len(steps)-1)
    elif command in ('prev','previous','back','go back'):
        if steps:
            sess['idx'] = max(sess.get('idx',0) - 1, 0)
    elif command in ('repeat','again','replay'):
        sess['idx'] = min(max(sess.get('idx',0), 0), max(len(steps)-1, 0))
    elif command == 'get':
        sess['idx'] = min(max(sess.get('idx',0), 0), max(len(steps)-1, 0))
    else:
        # Unknown command -> no change
        sess['idx'] = min(max(sess.get('idx',0), 0), max(len(steps)-1, 0))

    sessions.update_one(key, {"$set": sess}, upsert=True)
    idx = sess.get('idx', 0)
    step_text = steps[idx] if steps else 'No steps found.'
    return jsonify({
        "stepIndex": idx,
        "stepText": step_text,
        "totalSteps": len(steps)
    })

# ===== Voice: Read full ingredient list (scaled) =====
@app.route('/api/voice/read-ingredients', methods=['POST'])
def voice_read_ingredients():
    data = request.get_json() or {}
    recipe_id = (data.get('recipeId') or '').strip()
    servings = data.get('servings')
    user = (data.get('user') or '').strip()
    if not recipe_id:
        return jsonify({"error":"recipeId required"}), 400

    r = recipes_collection.find_one({"name": from_recipe_id(recipe_id)}, {"_id":0})
    if not r:
        return jsonify({"error":"Recipe not found"}), 404

    base = max(1, int(r.get('base_servings', 2)))
    if servings is None:
        # try to use session value
        sess = db.coach_sessions.find_one({"recipe_id": recipe_id}) or {}
        servings = int(sess.get('servings') or base)
    else:
        try: servings = int(servings)
        except: servings = base
    servings = min(max(servings,1),10)

    factor = servings / base

    # load user preferences if available
    pref = None
    try:
        if user:
            pref = user_preferences.find_one({"user": user, "recipe_id": recipe_id}) or {}
    except:
        pref = {}

    def apply_user_adjustments(name, qty, unit):
        if not isinstance(qty, (int, float)):
            return qty, unit
        lname = (name or '').lower()
        # salt adjustment
        salt_adj = pref.get('salt', 0) if pref else 0
        spice_adj = pref.get('spice', 0) if pref else 0
        cat = get_ingredient_category(lname)
        # apply salt preference to salt/sugar-like items
        if 'salt' in lname or 'sugar' in lname:
            try:
                factor_adj = 1 + (salt_adj * 0.1)
                qty = round(qty * factor_adj, 2)
            except:
                pass
        # apply spice preference to spice category
        if cat == 'spice' or any(tok in lname for tok in ['chili','pepper','masala','garam']):
            try:
                factor_adj = 1 + (spice_adj * 0.1)
                qty = round(qty * factor_adj, 2)
            except:
                pass
        return qty, unit

    def scale(items):
        out = []
        for ing in items or []:
            qty = ing.get('qty', '')
            unit = ing.get('unit','')
            name = ing.get('name','')
            if isinstance(qty, (int,float)) and qty:
                cat = get_ingredient_category((name or '').lower())
                new_qty, new_unit = scale_ingredient_dynamically(qty, unit, factor, cat, (name or '').lower())
                # apply user adjustments
                new_qty, new_unit = apply_user_adjustments(name, new_qty, new_unit)
            else:
                new_qty, new_unit = qty, unit
            out.append({"name": name, "qty": new_qty, "unit": new_unit})
        return out

    full = scale(r.get('ingredients', [])) + scale(r.get('basic_ingredients', []))
    spoken = []
    for ing in full:
        q = ing.get('qty')
        u = ing.get('unit') or ''
        n = ing.get('name') or ''
        if q == '' or q is None:
            spoken.append(n)
        else:
            spoken.append(f"{q} {u} {n}".strip())

    text = f"Here are the ingredients for {servings} servings: " + ", ".join(spoken)

    # persist servings back to session
    db.coach_sessions.update_one({"recipe_id": recipe_id}, {"$set": {"servings": servings}}, upsert=True)

    return jsonify({
        "servings": servings,
        "items": full,
        "text": text
    })

# ===== Voice: How much for a specific ingredient? =====
@app.route('/api/voice/how-much', methods=['POST'])
def voice_how_much():
    data = request.get_json() or {}
    recipe_id = (data.get('recipeId') or '').strip()
    query = (data.get('ingredient') or '').strip().lower()
    servings = data.get('servings')
    user = (data.get('user') or '').strip()
    if not recipe_id or not query:
        return jsonify({"error":"recipeId and ingredient required"}), 400

    r = recipes_collection.find_one({"name": from_recipe_id(recipe_id)}, {"_id":0})
    if not r:
        return jsonify({"error":"Recipe not found"}), 404

    base = max(1, int(r.get('base_servings', 2)))
    if servings is None:
        sess = db.coach_sessions.find_one({"recipe_id": recipe_id}) or {}
        servings = int(sess.get('servings') or base)
    else:
        try: servings = int(servings)
        except: servings = base
    servings = min(max(servings,1),10)
    factor = servings / base

    def best_match(target, candidates):
        t = target.lower()
        best = None
        best_score = -1
        for c in candidates:
            name = (c.get('name') or '').lower()
            if not name: continue
            if t == name:
                return c
            # partial match score
            score = 0
            if t in name: score += len(t)
            # token overlap
            for tok in t.split():
                if tok in name: score += 1
            if score > best_score:
                best = c; best_score = score
        return best

    items = (r.get('ingredients',[]) or []) + (r.get('basic_ingredients',[]) or [])
    target = best_match(query, items)
    if not target:
        return jsonify({"text": f"I couldn't find {query} in this recipe."}), 404

    qty = target.get('qty','')
    unit = target.get('unit','')
    name = target.get('name','')

    if isinstance(qty, (int,float)) and qty:
        cat = get_ingredient_category((name or '').lower())
        new_qty, new_unit = scale_ingredient_dynamically(qty, unit, factor, cat, (name or '').lower())
    else:
        new_qty, new_unit = qty, unit

    # apply user preference adjustments
    try:
        pref = user_preferences.find_one({"user": user, "recipe_id": recipe_id}) if user else None
    except:
        pref = None
    if pref and isinstance(new_qty, (int,float)):
        lname = (name or '').lower()
        if 'salt' in lname or 'sugar' in lname:
            salt_adj = pref.get('salt', 0)
            try:
                new_qty = round(new_qty * (1 + salt_adj * 0.1), 2)
            except:
                pass
        cat = get_ingredient_category(lname)
        if cat == 'spice' or any(tok in lname for tok in ['chili','pepper','masala','garam']):
            spice_adj = pref.get('spice', 0)
            try:
                new_qty = round(new_qty * (1 + spice_adj * 0.1), 2)
            except:
                pass

    if new_qty == '' or new_qty is None:
        text = f"{name} is used to taste."
    else:
        text = f"{name} is {new_qty} {new_unit} for {servings} servings."

    return jsonify({
        "ingredient": name,
        "qty": new_qty,
        "unit": new_unit,
        "servings": servings,
        "text": text
    })

# Conversational cooking: interactive phases
@app.route('/api/admin/recipes/search-cook', methods=['POST'])
def admin_search_cook():
    """Search recipes using cook.py fuzzy matching for admin"""
    try:
        if not COOK_AVAILABLE:
            return jsonify({"error": "Cook module not available"}), 500

        data = request.get_json() or {}
        query = (data.get("query") or "").strip()
        if not query:
            return jsonify({"error": "Query required"}), 400

        # Use cook.py's fuzzy search (returns either single recipe or disambiguate list)
        result = find_best_recipe(query, min_confidence=0.25, disambiguate_top_k=5)

        if result is None:
            return jsonify({
                "found": False,
                "options": [],
                "message": "No matches found. Try a more specific name."
            }), 404

        # If result has "_disambiguate", return the options
        if "_disambiguate" in result:
            options = []
            for opt in result["_disambiguate"]:
                # Get full recipe data from CSV for each option
                recipe_name = opt.get("name", "")
                csv_data = _csv_exact_lookup(_admin_csv_path(), recipe_name.lower()) or \
                          _csv_exact_lookup(_base_csv_path(), recipe_name.lower())

                if csv_data:
                    options.append({
                        "name": recipe_name,
                        "score": opt.get("score", 0),
                        "index": opt.get("index", 0),
                        "ingredients": csv_data.get("ingredients", ""),
                        "instructions": csv_data.get("instructions", "")
                    })

            return jsonify({
                "found": False,
                "disambiguate": True,
                "options": options,
                "message": f"Found {len(options)} close matches. Pick one:"
            })

        # Single confident match
        recipe_name = result.get("name", "")
        csv_data = _csv_exact_lookup(_admin_csv_path(), recipe_name.lower()) or \
                  _csv_exact_lookup(_base_csv_path(), recipe_name.lower())

        if csv_data:
            return jsonify({
                "found": True,
                "disambiguate": False,
                "options": [{
                    "name": csv_data.get("name", ""),
                    "score": 1.0,
                    "ingredients": csv_data.get("ingredients", ""),
                    "instructions": csv_data.get("instructions", "")
                }],
                "message": "Found exact match"
            })
        else:
            return jsonify({
                "found": False,
                "options": [],
                "message": "Match found but not in CSV"
            }), 404

    except Exception as e:
        print("Cook search error:", str(e))
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/recipes/csv/search', methods=['POST'])
def search_recipe_csv():
    try:
        data = request.get_json() or {}
        search_name = (data.get("name") or "").strip().lower()
        if not search_name:
            return jsonify({"error": "Recipe name required"}), 400

        # Exact match only. Prefer admin CSV, then base CSV
        admin_csv = _admin_csv_path()
        base_csv = _base_csv_path()
        if not os.path.exists(base_csv):
            return jsonify({"error": "CSV file not found"}), 500

        hit = _csv_exact_lookup(admin_csv, search_name) or _csv_exact_lookup(base_csv, search_name)
        if not hit:
            return jsonify({"error": "Recipe not found", "found": False}), 404
        return jsonify({"found": True, "recipes": [hit], "count": 1})
    except Exception as e:
        print("CSV search error:", str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/dishes', methods=['POST'])
def admin_add_dish():
    try:
        admin_email = request.args.get("admin")
        if not admin_email or admin_email != ADMIN_EMAIL:
            return jsonify({"error": "Admin access only"}), 403

        if 'photo' not in request.files:
            return jsonify({"error": "Photo file required"}), 400

        dish_name = (request.form.get("name") or "").strip()
        if not dish_name:
            return jsonify({"error": "Dish name required"}), 400

        photo = request.files['photo']
        if photo.filename == '':
            return jsonify({"error": "Photo file required"}), 400

        if not allowed_file(photo.filename):
            return jsonify({"error": "Invalid file type. Allowed: jpg, jpeg, png, gif, webp"}), 400

        # Exact match lookup across admin and base CSVs
        recipe_data = _csv_exact_lookup(_admin_csv_path(), dish_name.lower()) or _csv_exact_lookup(_base_csv_path(), dish_name.lower())
        if not recipe_data:
            return jsonify({"error": f"Recipe '{dish_name}' not found in CSV"}), 404

        filename = secure_filename(f"{datetime.datetime.now(datetime.timezone.utc).timestamp()}_{photo.filename}")
        filepath = os.path.join(UPLOAD_FOLDER, filename)
        photo.save(filepath)

        # Parse ingredients into structured format for storing
        ing_list = [i.strip() for i in (recipe_data.get('ingredients') or '').split(',') if i.strip()]
        ing_objs = [parse_ingredient_string(i) for i in ing_list]
        steps = [s.strip() for s in re.split(r'\.|\n', (recipe_data.get('instructions') or '')) if s.strip()]

        dish_doc = {
            "name": recipe_data["name"],
            "photo": f"/static/uploads/{filename}",
            "ingredients": recipe_data["ingredients"],  # Keep raw for CSV/display
            "ingredients_parsed": ing_objs,  # Add parsed version
            "instructions": recipe_data["instructions"],
            "steps": steps,
            "added_by": admin_email,
            "created_at": datetime.datetime.now(datetime.timezone.utc)
        }

        admin_dishes = db.admin_dishes
        admin_dishes.insert_one(dish_doc)

        return jsonify({
            "success": True,
            "message": "Dish added successfully",
            "dish": {
                "name": recipe_data["name"],
                "photo": f"/static/uploads/{filename}",
                "ingredients": recipe_data["ingredients"],
                "instructions": recipe_data["instructions"]
            }
        })
    except Exception as e:
        print("Admin dish error:", str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/dishes', methods=['GET'])
def admin_get_dishes():
    try:
        admin_email = request.args.get("admin")
        if not admin_email or admin_email != ADMIN_EMAIL:
            return jsonify({"error": "Admin access only"}), 403

        admin_dishes = db.admin_dishes
        dishes = list(admin_dishes.find({}, {"_id": 0}))
        # Re-parse ingredients using the current parser to correct older entries
        for dish in dishes:
            try:
                if "created_at" in dish:
                    dish["created_at"] = str(dish["created_at"])
                raw_ing = dish.get('ingredients') or ''
                ing_list = [i.strip() for i in raw_ing.split(',') if i.strip()]
                dish['ingredients_parsed'] = [parse_ingredient_string(i) for i in ing_list]
            except Exception:
                pass
        return jsonify(dishes)
    except Exception as e:
        print("Get dishes error:", str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/dishes/public', methods=['GET'])
def get_public_admin_dishes():
    try:
        admin_dishes = db.admin_dishes
        dishes = list(admin_dishes.find({}, {"_id": 0, "added_by": 0}))
        # Re-parse ingredients to apply fixes
        for dish in dishes:
            try:
                if "created_at" in dish:
                    dish["created_at"] = str(dish["created_at"])
                raw_ing = dish.get('ingredients') or ''
                ing_list = [i.strip() for i in raw_ing.split(',') if i.strip()]
                dish['ingredients_parsed'] = [parse_ingredient_string(i) for i in ing_list]
            except Exception:
                pass
        return jsonify(dishes)
    except Exception as e:
        print("Get public dishes error:", str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/dishes/publish', methods=['POST'])
def admin_publish_dish():
    try:
        admin_email = request.args.get("admin")
        if not admin_email or admin_email != ADMIN_EMAIL:
            return jsonify({"error": "Admin access only"}), 403

        name = ''
        photo_url = ''

        # Support multipart/form-data with optional photo, or JSON
        if request.content_type and request.content_type.startswith('multipart/form-data'):
            name = (request.form.get('name') or '').strip()
            if 'photo' in request.files and request.files['photo'].filename:
                photo = request.files['photo']
                if allowed_file(photo.filename):
                    filename = secure_filename(f"{datetime.datetime.now(datetime.timezone.utc).timestamp()}_{photo.filename}")
                    filepath = os.path.join(UPLOAD_FOLDER, filename)
                    photo.save(filepath)
                    photo_url = f"/static/uploads/{filename}"
        else:
            data = request.get_json() or {}
            name = (data.get('name') or '').strip()
            photo_url = (data.get('photo') or '').strip()

        if not name:
            return jsonify({"error":"name required"}), 400

        # Find recipe in admin CSV first, then base CSV
        recipe_data = _csv_exact_lookup(_admin_csv_path(), name.lower()) or _csv_exact_lookup(_base_csv_path(), name.lower())
        if not recipe_data:
            return jsonify({"error": f"Recipe '{name}' not found in CSV"}), 404

        # Parse ingredients and instructions
        ing_list = [i.strip() for i in (recipe_data.get('ingredients') or '').split(',') if i.strip()]
        ing_objs = [parse_ingredient_string(i) for i in ing_list]
        steps = [s.strip() for s in re.split(r'\.|\n', (recipe_data.get('instructions') or '')) if s.strip()]

        # Insert into admin_dishes (if not exists) with parsed ingredients
        try:
            existing = db.admin_dishes.find_one({'name': {'$regex': f'^{re.escape(name)}$', '$options':'i'}})
            if not existing:
                db.admin_dishes.insert_one({
                    'name': recipe_data['name'],
                    'photo': photo_url or '',
                    'ingredients': recipe_data.get('ingredients',''),
                    'ingredients_parsed': ing_objs,
                    'instructions': recipe_data.get('instructions',''),
                    'steps': steps,
                    'added_by': admin_email,
                    'created_at': datetime.datetime.now(datetime.timezone.utc)
                })
        except Exception as _e:
            print('admin_publish: failed to insert admin_dishes', str(_e))

        # Insert into main recipes_collection
        try:
            recipe_doc = {
                'name': recipe_data['name'],
                'cuisine': 'Indian',
                'time': '',
                'img': photo_url,
                'ingredients': ing_objs,
                'basic_ingredients': [],
                'steps': steps,
                'alternatives': [],
                'base_servings': 2,
                'ingredient_quantities': {}
            }
            recipes_collection.delete_many({'name': {'$regex': f'^{re.escape(name)}$', '$options':'i'}})
            recipes_collection.insert_one(recipe_doc)
        except Exception as _e:
            print('admin_publish: failed to insert into recipes_collection', str(_e))
            return jsonify({"error":"Failed to publish recipe", "detail": str(_e)}), 500

        return jsonify({"success": True, "message": "Published to site", "recipe": recipe_data, "photo": photo_url})
    except Exception as e:
        print('admin_publish_dish error:', str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/dishes/delete', methods=['POST'])
def admin_delete_dish():
    try:
        admin_email = request.args.get("admin")
        if not admin_email or admin_email != ADMIN_EMAIL:
            return jsonify({"error": "Admin access only"}), 403
        data = request.get_json() or {}
        name = (data.get('name') or '').strip()
        if not name:
            return jsonify({"error":"name required"}), 400

        # Remove from admin CSV
        path = _admin_csv_path()
        if os.path.exists(path):
            rows = []
            with open(path, 'r', encoding='utf-8') as f:
                reader = csv.DictReader(f)
                for row in reader:
                    if (row.get('RecipeName') or '').strip().lower() != name.lower():
                        rows.append(row)
            with open(path, 'w', encoding='utf-8', newline='') as f:
                w = csv.DictWriter(f, fieldnames=['RecipeName','Ingredients','Instructions'])
                w.writeheader()
                for rrow in rows:
                    w.writerow(rrow)

        # Remove from admin_dishes collection
        try:
            db.admin_dishes.delete_many({'name': {'$regex': f'^{re.escape(name)}$', '$options':'i'}})
        except Exception as _e:
            print('Failed to delete from admin_dishes:', str(_e))

        # Remove from main recipes collection
        try:
            recipes_collection.delete_many({'name': {'$regex': f'^{re.escape(name)}$', '$options':'i'}})
        except Exception as _e:
            print('Failed to delete from recipes_collection:', str(_e))

        return jsonify({"success": True, "message": f"Deleted {name}"})
    except Exception as e:
        print('admin_delete_dish error:', str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/voice/chat', methods=['POST'])
def voice_chat():
    data = request.get_json() or {}
    recipe_id = (data.get("recipeId") or "").strip()
    user_text = (data.get("turn") or "").lower().strip()
    user_email = (data.get("user") or "").strip()
    ctx = data.get("context") or {}

    recipe_name = from_recipe_id(recipe_id)
    r = recipes_collection.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})
    # If not found in main recipes collection, try admin_dishes CSV/admin entries
    if not r:
        admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_name)}$", "$options": "i"}}, {"_id":0})
        if not admin_dish:
            admin_dish = db.admin_dishes.find_one({"name": {"$regex": f"^{re.escape(recipe_id.replace('-', ' '))}$", "$options": "i"}}, {"_id":0})
        if admin_dish:
            ing_objs = [parse_ingredient_string(i) for i in (admin_dish.get('ingredients') or '').split(',') if i.strip()]
            steps = admin_dish.get('steps') or [s.strip() for s in re.split(r'\.|\n', (admin_dish.get('instructions') or '')) if s.strip()]
            r = {
                "name": admin_dish.get('name'),
                "cuisine": 'Indian',
                "time": '',
                "img": admin_dish.get('photo', ''),
                "ingredients": ing_objs,
                "basic_ingredients": [],
                "steps": steps,
                "alternatives": admin_dish.get('alternatives', []),
                "base_servings": 2,
                "ingredient_quantities": {}
            }

    # Final normalized-match fallback: handle punctuation or extra chars in CSV names
    if not r:
        def _norm(x):
            return re.sub(r'[^a-z0-9]', '', (x or '').lower())
        key = _norm(recipe_id)
        for cand in recipes_collection.find({}, {"_id":0, "name":1, "ingredients":1, "basic_ingredients":1, "steps":1, "alternatives":1, "base_servings":1, "ingredient_quantities":1}):
            if _norm(cand.get('name','')) == key:
                r = cand; break
        if not r:
            for cand in db.admin_dishes.find({}, {"_id":0, "name":1, "ingredients":1, "ingredients_parsed":1, "instructions":1, "steps":1, "alternatives":1}):
                if _norm(cand.get('name','')) == key:
                    ing_objs = [parse_ingredient_string(i) for i in (cand.get('ingredients') or '').split(',') if i.strip()]
                    steps = cand.get('steps') or [s.strip() for s in re.split(r'\.|\n', (cand.get('instructions') or '')) if s.strip()]
                    r = {
                        "name": cand.get('name'), "cuisine": 'Indian', "time": '', "img": cand.get('photo',''),
                        "ingredients": ing_objs, "basic_ingredients": [], "steps": steps, "alternatives": cand.get('alternatives',[]), "base_servings": 2, "ingredient_quantities": {}
                    }
                    break

    if not r:
        return jsonify(reply="Sorry, recipe not found.", context=ctx), 404

    ctx.setdefault("phase","start")
    ctx.setdefault("servings",None)
    ctx.setdefault("ingredient_status",{})
    ctx.setdefault("current_step",0)
    ctx.setdefault("scaled_ingredients",[])
    
    def has_any(words): return any(w in user_text for w in words)

    if ctx["phase"]=="start":
        ctx["phase"]="servings"
        return jsonify(reply="How many people are you cooking for? Say a number between 1 and 10.", context=ctx)

    if ctx["phase"]=="servings":
        word_to_num={"one":1,"two":2,"three":3,"four":4,"five":5,"six":6,"seven":7,"eight":8,"nine":9,"ten":10}
        m=re.search(r"\b(10|[1-9])\b", user_text)
        servings=None
        if m: servings=int(m.group(1))
        else:
            for w,n in word_to_num.items():
                if re.search(rf"\b{w}\b", user_text): servings=n; break
        if not servings or servings<1 or servings>10:
            return jsonify(reply="Please say a number between 1 and 10.", context=ctx)

        ctx["servings"]=servings
        base=max(1,int(r.get("base_servings",2))); factor=servings/base

        # Use intelligent scaling like the manual /api/recipes/<id>/scale endpoint
        def scale_ingredients_intelligently(items):
            """Scale ingredients intelligently based on ingredient type detection"""
            out = []
            for ing in items or []:
                qty = ing.get("qty", 0)
                unit = ing.get("unit", "")
                ing_name = ing.get("name", "").lower()

                # Get category from ingredient name
                category = get_ingredient_category(ing_name)

                if isinstance(qty, (int, float)) and qty:
                    # Use dynamic scaling based on ingredient type
                    new_qty, new_unit = scale_ingredient_dynamically(qty, unit, factor, category, ing_name)
                else:
                    new_qty = qty
                    new_unit = unit

                out.append({"name": ing.get("name"), "qty": new_qty, "unit": new_unit})
            return out

        scaled_ing = scale_ingredients_intelligently(r.get("ingredients", []))
        scaled_basic = scale_ingredients_intelligently(r.get("basic_ingredients", []))
        ctx["scaled_ingredients"] = scaled_ing + scaled_basic

        # Show first 5 ingredients in the voice response
        all_scaled = scaled_ing + scaled_basic
        ing_list = ", ".join([f"{i.get('name')}" for i in all_scaled[:5]])
        if len(all_scaled) > 5:
            ing_list += f", and {len(all_scaled)-5} more"
        
        ctx["phase"]="ingredients_check"
        reply = f"Okay, {servings} servings. You'll need {ing_list}. Do you have everything? Say 'yes' to continue or 'I don't have' something to mark it missing."
        return jsonify(reply=reply, context=ctx)

    if ctx["phase"]=="ingredients_check":
        names=[i.get("name","") for i in (r.get("ingredients",[])+r.get("basic_ingredients",[]))]
        lower={n.lower():n for n in names if n}
        for low, proper in lower.items():
            if f"don't have {low}" in user_text or f"no {low}" in user_text or f"missing {low}" in user_text:
                ctx["ingredient_status"][proper]="missing"
            if f"have {low}" in user_text:
                ctx["ingredient_status"][proper]="have"

        if has_any(["yes","yeah","yup","proceed","ready","let's start","lets start","start"]):
            ctx["phase"]="cooking"
            ctx["current_step"]=0
            step0=(r.get("steps") or [""])[0] if r.get("steps") else "No steps found."
            return jsonify(reply=f"Perfect! Let's start cooking. Step 1 of {len(r.get('steps',[]))}. {step0} Say 'done' when you finish this step.", context=ctx)

        if has_any(["instead of","use","swap","substitute"]):
            m=re.search(r"use (.+?) instead of (.+)", user_text)
            if m:
                alt=m.group(1).strip().title(); base_ing=m.group(2).strip().title()
                ok={"Oil":["Butter","Ghee"],"Butter":["Oil","Ghee"],"Milk":["Plant Milk","Water + Creamer"],
                    "Sugar":["Jaggery","Honey"],"Yogurt":["Curd","Buttermilk"],"Cream":["Milk + Butter","Cashew Paste"],
                    "Spices":["Garam Masala","Curry Powder"]}
                valid = alt in ok.get(base_ing,[])
                if valid:
                    ctx["ingredient_status"][base_ing]="missing"; ctx["ingredient_status"][alt]="have"
                    return jsonify(reply=f"Yes, {alt} works as a substitute for {base_ing}. Say 'yes' when ready to start cooking.", context=ctx)
                else:
                    opts=ok.get(base_ing,[]); suggest=(", ".join(opts)) if opts else "a related variation"
                    return jsonify(reply=f"{alt} may not be ideal for {base_ing}. Consider: {suggest}. Say 'yes' if ready.", context=ctx)

        if has_any(["no","missing","don't have","do not have"]):
            rules={"Oil":["Butter","Ghee"],"Butter":["Oil","Ghee"],"Sugar":["Jaggery","Honey"],
                   "Yogurt":["Curd","Buttermilk"],"Cream":["Milk + Butter","Cashew Paste"],
                   "Spices":["Garam Masala","Curry Powder"]}
            alt_list=r.get("alternatives",[]); subs=[]
            for ing_name,status in ctx.get("ingredient_status",{}).items():
                if status=="missing":
                    cand=rules.get(ing_name,[])
                    if alt_list: cand+=alt_list
                    if cand: subs.append(f"{ing_name}: try "+", ".join(cand))
            msg=("Here are some alternatives: "+" ; ".join(subs)+". Say 'yes' when ready.") if subs else \
                (("You can try related variations: "+", ".join(alt_list)) if alt_list else "Consider a related variation.") + " Say 'yes' when ready."
            return jsonify(reply=msg, context=ctx)

        return jsonify(reply="Say 'yes' if you have everything, 'no' for alternatives, or say 'I don't have sugar' to mark missing.", context=ctx)

    if ctx["phase"]=="cooking":
        steps=r.get("steps",[])
        if not steps: return jsonify(reply="No steps found for this recipe.", context=ctx)
        idx=int(ctx.get("current_step",0))
        
        if has_any(["stop","exit","quit","cancel","done cooking","finished"]):
            ctx["phase"]="feedback"
            return jsonify(reply="Great! Let's record how the dish turned out. How was the salt level? Say 'less salty', 'perfect', or 'too salty'.", context=ctx)
        
        if has_any(["repeat","again"]): 
            return jsonify(reply=f"Step {idx+1}. {steps[idx]}", context=ctx)
        
        if has_any(["back","previous"]):
            if idx>0: idx-=1; ctx["current_step"]=idx
            return jsonify(reply=f"Going back. Step {idx+1} of {len(steps)}. {steps[idx]} Say 'done' when finished.", context=ctx)
        
        if has_any(["next","continue","done"]):
            if idx < len(steps)-1:
                idx+=1; ctx["current_step"]=idx
                return jsonify(reply=f"Step {idx+1} of {len(steps)}. {steps[idx]} Say 'done' when you finish this step.", context=ctx)
            else:
                ctx["phase"]="feedback"
                return jsonify(reply="All steps completed! Let's record feedback. How was the salt level? Say 'less salty', 'perfect', or 'too salty'.", context=ctx)
        
        if "don't have" in user_text or "missing" in user_text:
            return jsonify(reply="Let's pause. Tell me which ingredient is missing, and I'll suggest a substitute.", context=ctx)
        
        if has_any(["help","what can i say"]):
            return jsonify(reply="Say 'done', 'next', 'back', 'repeat', or 'stop' to end cooking.", context=ctx)
        
        return jsonify(reply=f"Step {idx+1} of {len(steps)}. {steps[idx]} Say 'done' when you finish this step.", context=ctx)

    if ctx["phase"]=="feedback":
        salt_val=0
        if has_any(["less salty","less salt","reduce salt","too much salt"]):
            salt_val=-1
            ctx["phase"]="spice_feedback"
            ctx["salt_feedback"]=-1
            return jsonify(reply="Got it, I'll reduce the salt next time. How was the spice level? Say 'less spicy', 'perfect', or 'too spicy'.", context=ctx)
        elif has_any(["perfect","just right","good","great"]):
            salt_val=0
            ctx["phase"]="spice_feedback"
            ctx["salt_feedback"]=0
            return jsonify(reply="Perfect! How was the spice level? Say 'less spicy', 'perfect', or 'too spicy'.", context=ctx)
        elif has_any(["more salt","too bland","needs salt"]):
            salt_val=1
            ctx["phase"]="spice_feedback"
            ctx["salt_feedback"]=1
            return jsonify(reply="Got it, I'll add more salt next time. How was the spice level? Say 'less spicy', 'perfect', or 'too spicy'.", context=ctx)
        else:
            return jsonify(reply="How was the salt level? Say 'less salty', 'perfect', or 'too salty'.", context=ctx)

    if ctx["phase"]=="spice_feedback":
        spice_val=0
        if has_any(["less spicy","mild","reduce spice","too spicy"]):
            spice_val=-1
        elif has_any(["perfect","just right","good","great"]):
            spice_val=0
        elif has_any(["more spice","add spice","increase spice"]):
            spice_val=1
        
        if user_email:
            cooking_feedback.insert_one({
                "user":user_email,"recipe_id":recipe_id,
                "salt":ctx.get("salt_feedback",0),"spice":spice_val,
                "servings":ctx.get("servings",2),
                "created_at":datetime.datetime.now(datetime.timezone.utc)
            })
            pref=user_preferences.find_one({"user":user_email,"recipe_id":recipe_id})
            new_salt=(pref.get("salt",0) if pref else 0) + ctx.get("salt_feedback",0)
            new_spice=(pref.get("spice",0) if pref else 0) + spice_val
            user_preferences.update_one({"user":user_email,"recipe_id":recipe_id},{"$set":{"user":user_email,"recipe_id":recipe_id,"salt":new_salt,"spice":new_spice,"updated_at":datetime.datetime.now(datetime.timezone.utc)}},upsert=True)
        
        return jsonify(reply="Thanks for the feedback! Your preferences are saved. Happy cooking!", context=ctx)

    return jsonify(reply="Say 'start' to begin.", context=ctx)

# Auth / Pantry / Favorites / Feedback (unchanged minimal versions)
@app.route('/api/auth/register', methods=['POST'])
def auth_register():
    data=request.get_json() or {}; email=data.get("email"); password=data.get("pass") or data.get('password')
    if not email or not password: return jsonify({"success":False,"error":"Email and password are required"}), 400
    # Prevent registering the reserved admin email
    if email.lower() == ADMIN_EMAIL.lower():
        return jsonify({"success":False,"error":"Cannot register admin user"}), 403
    if users_collection.find_one({"email":email}): return jsonify({"success":False,"error":"User already exists"}), 400
    hashed=generate_password_hash(password)
    user={"email":email,"password":hashed,"created_at":datetime.datetime.now(datetime.timezone.utc),"isAdmin": False}
    users_collection.insert_one(user)
    return jsonify({"success":True,"user":{"email":email}})

@app.route('/api/auth/login', methods=['POST'])
def auth_login():
    # Accept JSON or form-encoded requests
    data = {}
    try:
        if request.is_json:
            data = request.get_json() or {}
        else:
            data = request.form.to_dict() or request.values.to_dict() or {}
    except Exception:
        data = request.form.to_dict() or request.values.to_dict() or {}
    email = (data.get('email') or data.get('username') or '').strip()
    password = (data.get('pass') or data.get('password') or '').strip()
    if not email or not password:
        return jsonify({"success":False,"error":"Email and password are required"}), 400

    user = users_collection.find_one({"email": email})
    # default admin pass from env
    DEFAULT_ADMIN_PASS = os.getenv('DEFAULT_ADMIN_PASS', 'admin123')

    # Check DB hash and allow admin default password fallback
    check_hash_ok = False
    try:
        if user:
            stored_hash = user.get("password", "")
            if stored_hash:
                check_hash_ok = check_password_hash(stored_hash, password)
    except Exception:
        pass

    default_pass_match = (password == DEFAULT_ADMIN_PASS)

    # Accept if password matches stored hash
    if user and check_hash_ok:
        pass
    # If admin email and password matches default admin password, upsert admin user and accept
    elif email.lower() == ADMIN_EMAIL.lower() and default_pass_match:
        try:
            hashed = generate_password_hash(DEFAULT_ADMIN_PASS)
            users_collection.update_one(
                {"email": ADMIN_EMAIL},
                {
                    "$set": {
                        "email": ADMIN_EMAIL,
                        "password": hashed,
                        "isAdmin": True,
                        "created_at": datetime.datetime.now(datetime.timezone.utc)
                    }
                },
                upsert=True
            )
            user = users_collection.find_one({"email": ADMIN_EMAIL})
        except Exception as e:
            return jsonify({"success": False, "error": "Server error"}), 500
    else:
        return jsonify({"success": False, "error": "Invalid credentials"}), 401

    # Generate a secure random token with expiry
    token = secrets.token_urlsafe(32)
    now = datetime.datetime.now(datetime.timezone.utc)
    expires_at = now + datetime.timedelta(hours=TOKEN_EXPIRY_HOURS)

    users_collection.update_one(
        {"_id": user["_id"]},
        {
            "$set": {
                "session_token": token,
                "token_expires_at": expires_at,
                "last_login": now
            }
        }
    )
    print('auth_login success for', email)
    return jsonify({
        "success": True,
        "token": token,
        "expires_in": TOKEN_EXPIRY_HOURS * 3600,
        "user": {"email": user.get('email'), "isAdmin": user.get("isAdmin", False)}
    })

@app.route('/api/auth/me', methods=['GET'])
def auth_me():
    # Check Authorization header Bearer <token> (required for security)
    auth = request.headers.get('Authorization','')
    token = ''
    if auth.startswith('Bearer '):
        token = auth.split(' ',1)[1].strip()

    if not token:
        return jsonify({"success":False,"error":"No Bearer token provided"}), 401

    user = users_collection.find_one({"session_token": token})
    if not user:
        return jsonify({"success":False,"error":"Invalid token"}), 401

    # Check token expiry using safe comparison
    expires_at = user.get("token_expires_at")
    if is_token_expired(expires_at):
        users_collection.update_one({"_id": user["_id"]}, {"$unset": {"session_token": ""}})
        return jsonify({"success":False,"error":"Token expired"}), 401

    # Return expiry time if it exists, ensuring it's timezone-aware
    expiry_iso = None
    if expires_at:
        if isinstance(expires_at, datetime.datetime):
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=datetime.timezone.utc)
            expiry_iso = expires_at.isoformat()

    return jsonify({
        "success": True,
        "user": {"email": user.get('email'), "isAdmin": user.get('isAdmin', False)},
        "token_expires_at": expiry_iso
    })

@app.route('/api/auth/logout', methods=['POST'])
def auth_logout():
    auth = request.headers.get('Authorization','')
    token = ''
    if auth.startswith('Bearer '):
        token = auth.split(' ',1)[1].strip()
    else:
        data = request.get_json() or {}
        token = data.get('token','')
    if not token:
        return jsonify({"success":False,"error":"No token provided"}), 400
    users_collection.update_one({"session_token": token},{"$unset":{"session_token":""}})
    return jsonify({"success":True})

@app.route('/api/pantry', methods=['GET','POST'])
def pantry():
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email is required"}), 401
    if not users_collection.find_one({"email":user}): return jsonify({"error":"Invalid user"}), 401
    if request.method=='GET':
        items=list(pantry_collection.find({"user":user})); 
        for x in items: x["_id"]=str(x["_id"])
        return jsonify(items)
    data=request.get_json() or {}; name=data.get("name"); expiry=int(data.get("expiry",7))
    if not name: return jsonify({"error":"Item name required"}), 400
    doc={"user":user,"name":name,"expiry":expiry,"added_at":datetime.datetime.now(datetime.timezone.utc)}
    pantry_collection.insert_one(doc); return jsonify({"message":"Item added"})

@app.route('/api/pantry/<item_id>', methods=['DELETE'])
def pantry_delete(item_id):
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email is required"}), 401
    q={"_id":ObjectId(item_id),"user":user}
    if not pantry_collection.find_one(q): return jsonify({"error":"Item not found"}), 404
    pantry_collection.delete_one(q); return jsonify({"message":"Item deleted"})

def has_hindi_characters(text):
    """Check if text contains Hindi characters (Devanagari script)"""
    if not text:
        return False
    # Hindi Unicode range: U+0900 to U+097F (Devanagari script)
    for char in text:
        if '\u0900' <= char <= '\u097F':
            return True
    return False

def clean_ingredient(text):
    """Extract keywords from ingredient text, ignoring quantities, units, and common words"""
    if not text:
        return set()

    text = text.lower()
    # Remove quantities and common units
    text = re.sub(r'\d+(?:[\./]\d+)?', '', text)
    text = re.sub(r'\b(g|kg|mg|lb|oz|cup|cups|tbsp|tbs|tsp|ml|l|litre|liter|piece|pieces|pinch|dash|handful|clove|cloves|leaf|leaves|stick|sticks|strand|strands|inch|cm|mm|on|of|and|to|a|an|the)\b', '', text)

    # Extract words (letters only)
    words = re.findall(r'[a-z]+', text)
    return set(words)

@app.route('/api/pantry/match-recipes', methods=['POST'])
def match_recipes():
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email is required"}), 401
    if not users_collection.find_one({"email":user}): return jsonify({"error":"Invalid user"}), 401

    data=request.get_json() or {}
    pantry_items=data.get("pantryItems",[])
    match_threshold=float(data.get("matchThreshold",70))/100

    if not pantry_items: return jsonify({"matches":[]})

    # Extract keyword tokens from user ingredients
    user_keywords = set()
    for item in pantry_items:
        user_keywords.update(clean_ingredient(item))

    csv_path=os.path.join(os.path.dirname(os.path.dirname(__file__)), "training", "IndianRecipes_English.csv")
    if not os.path.exists(csv_path):
        print(f"CSV not found at: {os.path.abspath(csv_path)}")
        return jsonify({"error":"Recipe database not found"}), 500

    try:
        matched_recipes=[]
        recipe_count=0
        with open(csv_path, 'r', encoding='utf-8', errors='ignore') as f:
            reader=csv.DictReader(f)
            for row in reader:
                recipe_count+=1
                if not row: continue

                recipe_name=row.get('RecipeName', '').strip()
                ingredients_str=row.get('Ingredients', '').strip()
                instructions=row.get('Instructions', '').strip()

                if not recipe_name or not ingredients_str: continue

                # Skip recipes with Hindi/non-English characters in name or ingredients
                if has_hindi_characters(recipe_name) or has_hindi_characters(ingredients_str):
                    continue

                # Parse individual ingredients and keep original text for missing list
                recipe_ingredients_list=[ing.strip() for ing in ingredients_str.split(',') if ing.strip()]

                # Extract keywords from each ingredient and build a map
                recipe_keywords = set()
                ingredient_keywords_map = {}
                for ing in recipe_ingredients_list:
                    ing_keywords = clean_ingredient(ing)
                    ingredient_keywords_map[ing] = ing_keywords
                    recipe_keywords.update(ing_keywords)

                if not recipe_keywords:
                    continue

                # Find matched and missing ingredients using keyword matching
                matched_ingredients = []
                missing_ingredients = []

                for ing in recipe_ingredients_list:
                    ing_keywords = ingredient_keywords_map[ing]
                    # Check if any keywords from this ingredient match user keywords
                    if ing_keywords & user_keywords:
                        matched_ingredients.append(ing)
                    else:
                        missing_ingredients.append(ing)

                # Calculate match score as intersection over total recipe ingredients
                if recipe_keywords:
                    common_keywords = user_keywords & recipe_keywords
                    match_score = len(common_keywords) / len(recipe_keywords)
                else:
                    match_score = 0

                match_percentage = int(match_score * 100)

                if match_score >= match_threshold:
                    # Parse steps from instructions
                    steps = []
                    if instructions:
                        steps = [s.strip() for s in re.split(r'\.|\n', instructions) if s.strip()]

                    # Parse ingredients into objects
                    ing_objs = []
                    for ing_str in recipe_ingredients_list:
                        ing_objs.append(parse_ingredient_string(ing_str))

                    matched_recipes.append({
                        "name": recipe_name,
                        "id": to_recipe_id(recipe_name),
                        "matchPercentage": match_percentage,
                        "totalIngredients": len(recipe_ingredients_list),
                        "matchedIngredients": len(matched_ingredients),
                        "missingIngredients": missing_ingredients,
                        "allIngredients": recipe_ingredients_list,
                        "ingredients": ing_objs,
                        "steps": steps,
                        "instructions": instructions[:200] if instructions else ""
                    })

        matched_recipes.sort(key=lambda x: x['matchPercentage'], reverse=True)
        print(f"Processed {recipe_count} recipes, found {len(matched_recipes)} matches for user {user}")
        return jsonify({"matches": matched_recipes})
    except Exception as e:
        print(f"Recipe matching error for user {user}: {str(e)}")
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

@app.route('/api/pantry/generate-recipe', methods=['POST'])
def generate_pantry_recipe():
    """Generate a recipe using Gemini based on available ingredients"""
    user = request.args.get("user")
    if not user: return jsonify({"error":"User email is required"}), 401
    if not users_collection.find_one({"email":user}): return jsonify({"error":"Invalid user"}), 401

    data = request.get_json() or {}
    pantry_items = data.get("pantryItems", [])
    if not pantry_items: return jsonify({"error":"No ingredients provided"}), 400

    api_key = os.getenv('GEMINI_API_KEY')
    if not api_key:
        return jsonify({"error":"GEMINI_API_KEY not set"}), 400

    # Build ingredient list for prompt
    ing_list = ", ".join(pantry_items[:15]) if pantry_items else ""
    prompt = (
        "You are an expert Indian chef. Create a delicious recipe using ONLY these ingredients:\n"
        f"{ing_list}\n\n"
        "Return EXACTLY ONE CSV row (no header, no extra text) with THREE columns in double quotes:\n"
        "1) RecipeName, 2) Ingredients for 2 SERVINGS (comma-separated with quantities), 3) Step-by-step instructions (IMPORTANT: separate each step with a pipe | character, one step per line).\n"
        "\nINGREDIENT UNITS for 2 SERVINGS:\n"
        "- Weight: grams (g)\n"
        "- Oil/Ghee/Butter: tablespoons (tbsp)\n"
        "- Milk/Water/Yogurt/Cream: cups\n"
        "- Spices/Salt: teaspoons or tablespoons\n"
        "- Count items: pieces\n"
        "\nExample output with STEP SEPARATION:\n"
        '"Simple Curry","1 onion, 2 tomatoes, 1 tbsp oil, 1 tsp salt, 1 tbsp spice mix, 1 cup water","Heat oil until hot. | Add onion and cook until golden brown, about 2 minutes. | Add tomatoes and cook for 5 minutes stirring occasionally. | Add spices and water, mix well. | Simmer on low heat for 10 minutes until flavors blend. | Serve hot with rice or bread."\n'
        "\nIMPORTANT: Each step must be separated by | character. Do not skip the | separator between steps. Respond ONLY with the single CSV row. No explanations, no extra text."
    )

    try:
        MODEL = os.getenv('GEMINI_MODEL', 'gemini-2.5-flash')
        url = f"https://generativelanguage.googleapis.com/v1/models/{MODEL}:generateContent?key={api_key}"
        payload = {"contents": [{"role": "user", "parts": [{"text": prompt}]}]}
        r = requests.post(url, headers={'Content-Type':'application/json'}, data=json.dumps(payload), timeout=60)
        if r.status_code != 200:
            return jsonify({"error":"Gemini API error","detail": r.text}), 502

        out = r.json()
        text = ''
        try:
            parts = out['candidates'][0]['content']['parts']
            for p in parts:
                if 'text' in p:
                    text += p['text']
        except Exception:
            text = ''

        # Parse CSV row
        m = re.search(r'\".*?\"\s*,\s*\".*?\"\s*,\s*\"[\s\S]*?\"', text)
        if not m:
            line = text.strip().splitlines()[0] if text.strip() else ''
        else:
            line = m.group(0)

        if not line:
            return jsonify({"error":"Failed to generate recipe"}), 502

        # Parse CSV row safely
        import io as _io
        try:
            reader = csv.reader(_io.StringIO(line))
            row = next(reader)
            if len(row) < 3:
                return jsonify({"error":"Invalid response format"}), 502
            recipe_name = row[0].strip()
            ingredients_str = row[1].strip()
            instructions_str = row[2].strip()
        except Exception as e:
            return jsonify({"error":"Parse failed","detail": str(e)}), 502

        # Parse ingredients and steps
        ing_list = [i.strip() for i in ingredients_str.split(',') if i.strip()]
        ing_objs = [parse_ingredient_string(i) for i in ing_list]

        # Parse steps - first try pipe separator, then sentence boundaries
        steps = [s.strip() for s in instructions_str.split('|') if s.strip()]

        # If no pipes found, try to split by sentences (period followed by space and capital letter, or numbered steps)
        if len(steps) <= 1:
            # Try splitting by periods (sentence-based)
            sentences = re.split(r'(?<=[.!?])\s+', instructions_str.strip())
            steps = [s.strip() for s in sentences if s.strip() and len(s.strip()) > 10]

        # If still only one step, try splitting by common conjunctions or step markers
        if len(steps) <= 1:
            # Try splitting by numbered markers or "and" with action words
            potential_steps = re.split(r'(?:^|\s)(?:\d+[\.)]\s+|Then\s+|After\s+|Once\s+|Next\s+)', instructions_str, flags=re.IGNORECASE)
            potential_steps = [s.strip() for s in potential_steps if s.strip() and len(s.strip()) > 8]
            if len(potential_steps) > 1:
                steps = potential_steps

        # Ensure we have at least 1 step
        if not steps:
            steps = [instructions_str.strip()]

        return jsonify({
            "success": True,
            "recipe": {
                "name": recipe_name,
                "ingredients": ing_objs,
                "steps": steps,
                "alternatives": [
                    "Use any available oil instead of specific type",
                    "Adjust spice level to taste",
                    "Can be cooked in pressure cooker or regular pot"
                ],
                "base_servings": 2
            }
        })
    except Exception as e:
        print(f"Recipe generation error: {str(e)}")
        return jsonify({"error": str(e)}), 500

@app.route('/api/favorites', methods=['GET','POST'])
def favorites():
    user=request.args.get("user")
    if not user: return jsonify({"error":"User email is required"}), 401
    if request.method=='GET':
        rows=list(favorites_collection.find({"user":user})); out=[]
        for f in rows:
            rid=f.get("recipeId")
            rec=recipes_collection.find_one({"name": from_recipe_id(rid)}, {"_id":0,"name":1,"cuisine":1,"img":1})
            if rec: out.append({"id": to_recipe_id(rec["name"]), "name": rec["name"], "cuisine": rec.get("cuisine",""), "img": rec.get("img","")})
        return jsonify(out)
    data=request.get_json() or {}; rid=data.get("recipeId")
    if not rid: return jsonify({"error":"Recipe ID required"}), 400
    recipe_name=from_recipe_id(rid)
    if not recipes_collection.find_one({"name":recipe_name}): return jsonify({"error":"Recipe not found"}), 404
    favorites_collection.update_one({"user":user,"recipeId":rid},{"$set":{"user":user,"recipeId":rid,"addedAt":datetime.datetime.now(datetime.timezone.utc)}},upsert=True)
    return jsonify({"message":"Added to favorites"})

@app.route('/api/feedback', methods=['GET','POST'])
def feedback():
    if request.method=='GET':
        rid=request.args.get("recipeId"); rows=list(feedback_collection.find({"recipeId":rid},{"_id":0})); return jsonify(rows)
    data=request.get_json() or {}; feedback_collection.insert_one(data); return jsonify({"message":"Feedback submitted"})

# ===== Gemini preview and CSV approval =====
@app.route('/api/admin/recipes/preview', methods=['POST'])
@require_admin_auth
def admin_recipe_preview():
    try:

        # Accept JSON or form
        data = request.get_json() or {}
        dish_name = (data.get('name') or request.form.get('name') or '').strip()
        if not dish_name:
            return jsonify({"error":"Dish name required"}), 400

        # Exact match check in CSVs; if exists, return it (no Gemini)
        hit = _csv_exact_lookup(_admin_csv_path(), dish_name.lower()) or _csv_exact_lookup(_base_csv_path(), dish_name.lower())
        if hit:
            return jsonify({"found": True, "recipe": {**hit, "photo": ""}})

        api_key = os.getenv('GEMINI_API_KEY')
        if not api_key:
            return jsonify({"error":"GEMINI_API_KEY not set"}), 400

        # Build Gemini text-only request matching Indian recipe CSV format
        # The CSV format is: RecipeName,Ingredients,Instructions
        # Ingredients: comma-separated list (e.g., "250g rice, 2 eggs, 1 tbsp oil, 1 tsp salt")
        # Instructions: period-separated steps as a single paragraph
        prompt = (
            "You are an Indian recipe expert. Generate a recipe for the following dish in STRICT CSV format.\n"
            "CRITICAL: Return ONLY the CSV row, nothing else. No markdown, no backticks, no explanation, no extra text.\n"
            "\n"
            "CSV Format: Exactly THREE columns in double quotes, separated by commas.\n"
            "Column 1: Exact dish name (RecipeName)\n"
            "Column 2: Ingredients for 2 SERVINGS (comma-separated list)\n"
            "Column 3: Instructions as a single paragraph (steps separated by periods)\n"
            "\n"
            f"Dish to create: {dish_name}\n"
            "\n"
            "INGREDIENTS FORMAT (for 2 servings):\n"
            "- Grains/Pulses: grams (g) - '250g rice', '100g urad dal', '200g paneer'\n"
            "- Oil/Ghee/Butter: tablespoons (tbsp) - '1 tbsp oil', '2 tbsp ghee', '1.5 tbsp butter'\n"
            "- Liquid (milk/water/yogurt/cream): cups - '1 cup milk', '2 cups water', '0.5 cup yogurt'\n"
            "- Spices/Salt: teaspoons (tsp) or tablespoons (tbsp) - '1 tsp salt', '0.5 tsp turmeric', '1 tbsp ginger-garlic paste'\n"
            "- Vegetables/Meat/Items: pieces or quantity - '1 onion', '2 green chillies', '200g chicken', '3 cloves garlic'\n"
            "\n"
            "INSTRUCTIONS FORMAT:\n"
            "- Write as a single continuous paragraph\n"
            "- Use periods (.) to separate distinct cooking steps\n"
            "- Each complete instruction should end with a period\n"
            "- Example: 'Boil water. Add rice and salt. Cook for 15 minutes. Let cool. Serve hot.'\n"
            "\n"
            "EXAMPLES OF VALID CSV ROWS:\n"
            '"Tea","1 cup water, 1 cup milk, 1 tea bag, 1 tsp sugar","Boil water. Add tea bag. Steep 3-5 minutes. Add milk and sugar. Serve hot."\n'
            '"Masala Dosa","250g rice, 100g urad dal, 5g fenugreek, 300g potatoes, 1 onion, 2 green chillies, 1 tbsp oil, 1 tsp salt, 0.5 tsp turmeric","Soak rice and dal overnight. Grind to smooth batter. Ferment 6-8 hours. Boil potatoes with turmeric. Chop onion and green chillies. Heat tawa. Spread batter thin. Cook until golden. Add potato filling. Fold. Serve with sambar and chutney."\n'
            '"Egg Fried Rice","200g cooked rice, 2 eggs, 100g mixed vegetables, 2 tbsp oil, 2 cloves garlic, 1 tsp soy sauce, salt to taste","Heat oil in wok. Add chopped garlic. Add vegetables. Stir-fry 2 minutes. Break eggs and scramble. Add cooked rice. Add soy sauce and salt. Mix well. Serve hot."\n'
            "\n"
            "IMPORTANT RULES:\n"
            "1. Return ONLY a CSV row - nothing before or after\n"
            "2. Use commas ONLY between the three columns, not within fields\n"
            "3. Ingredients must be comma-separated list (NO periods in ingredients)\n"
            "4. Instructions must use periods to separate steps (NO commas in instructions)\n"
            "5. If an ingredient name contains a comma, describe it differently (e.g., 'ginger-garlic paste' not 'ginger, garlic paste')\n"
            "6. Do not use line breaks or newlines - keep as single line\n"
            "7. Match the Indian recipe style and cooking methods"
        )
        MODEL = os.getenv('GEMINI_MODEL', 'gemini-2.5-flash')
        url = f"https://generativelanguage.googleapis.com/v1/models/{MODEL}:generateContent?key={api_key}"
        payload = {"contents": [{"role": "user", "parts": [{"text": prompt}]}]}
        r = requests.post(url, headers={'Content-Type':'application/json'}, data=json.dumps(payload), timeout=60)
        if r.status_code != 200:
            return jsonify({"error":"Gemini API error","detail": r.text}), 502
        out = r.json()
        text = ''
        try:
            parts = out['candidates'][0]['content']['parts']
            for p in parts:
                if 'text' in p:
                    text += p['text']
        except Exception:
            text = ''

        if not text or not text.strip():
            return jsonify({"error":"Gemini returned empty response","raw": ""}), 502

        # Clean up the response: remove markdown code blocks if present
        cleaned_text = text.strip()
        # Remove markdown code blocks (```csv ... ``` or ``` ... ```)
        cleaned_text = re.sub(r'```(?:csv|json)?\s*\n?', '', cleaned_text)
        cleaned_text = re.sub(r'\n?```\s*$', '', cleaned_text)
        # Remove common prefix text like "Here is the CSV row:" or "Here's the recipe:"
        cleaned_text = re.sub(r'^[^"]*', '', cleaned_text)
        cleaned_text = cleaned_text.strip()

        # Try multiple regex patterns to find the CSV row
        line = None
        patterns = [
            r'\"[^"]*\"\s*,\s*\"[^"]*\"\s*,\s*\"[^"]*\"',  # Simple pattern
            r'\".*?\"\s*,\s*\".*?\"\s*,\s*\"[\s\S]*?\"',     # Original pattern with non-greedy matching
            r'^"[^"]*","[^"]*",".*"$',                        # Alternative without escapes
        ]

        for pattern in patterns:
            m = re.search(pattern, cleaned_text, re.MULTILINE | re.DOTALL)
            if m:
                line = m.group(0).strip()
                break

        # If still no match, try to extract the first non-empty line that looks like CSV
        if not line:
            for text_line in cleaned_text.split('\n'):
                text_line = text_line.strip()
                if text_line.startswith('"') and text_line.count('"') >= 6:  # At least 6 quotes for 3 fields
                    line = text_line
                    break

        if not line:
            return jsonify({"error":"Gemini response parsing failed","raw": text[:500]}), 502

        # Parse CSV row safely
        import io as _io
        try:
            reader = csv.reader(_io.StringIO(line))
            row = next(reader)
            if len(row) < 3:
                return jsonify({"error":"Parsed row has fewer than 3 columns","raw": line}), 502
            name = row[0].strip()
            ingredients = row[1].strip()
            instructions = row[2].strip()

            # Validate that we have reasonable content
            if not name or not ingredients or not instructions:
                return jsonify({"error":"CSV fields are empty","raw": line}), 502
        except Exception as e:
            return jsonify({"error":"CSV parse failed","detail": str(e), "raw": line}), 502

        preview = {"name": dish_name, "ingredients": ingredients, "instructions": instructions, "photo": ""}
        return jsonify({"found": False, "preview": preview})
    except Exception as e:
        print('admin_recipe_preview error:', str(e))
        return jsonify({"error": str(e)}), 500

@app.route('/api/admin/recipes/approve', methods=['POST'])
@require_admin_auth
def admin_recipe_approve():
    try:
        # Support both JSON body and multipart form-data with file
        name = ''
        ingredients = ''
        instructions = ''
        photo_url = ''

        if request.content_type and request.content_type.startswith('multipart/form-data'):
            # form with potential file
            name = (request.form.get('name') or '').strip()
            ingredients = (request.form.get('ingredients') or '').strip()
            instructions = (request.form.get('instructions') or '').strip()
            if 'photo' in request.files and request.files['photo'].filename:
                photo = request.files['photo']
                # Validate file upload
                is_valid, validation_msg = validate_upload_file(photo)
                if not is_valid:
                    return jsonify({"error": validation_msg}), 400

                filename = secure_filename(f"{datetime.datetime.now(datetime.timezone.utc).timestamp()}_{photo.filename}")
                filepath = os.path.join(UPLOAD_FOLDER, filename)
                photo.save(filepath)
                photo_url = f"/static/uploads/{filename}"
        else:
            data = request.get_json() or {}
            name = (data.get('name') or '').strip()
            ingredients = (data.get('ingredients') or '').strip()
            instructions = (data.get('instructions') or '').strip()
            photo_url = (data.get('photo') or '').strip()

        if not name or not ingredients or not instructions:
            return jsonify({"error":"name, ingredients, instructions required"}), 400

        _ensure_admin_csv_header()
        path = _admin_csv_path()
        # Read all, remove duplicates of same name (case-insensitive)
        rows = []
        if os.path.exists(path):
            with open(path, 'r', encoding='utf-8') as f:
                reader = csv.DictReader(f)
                for row in reader:
                    if (row.get('RecipeName') or '').strip().lower() != name.lower():
                        rows.append(row)
        # Write back with new row first to prefer admin data
        with open(path, 'w', encoding='utf-8', newline='') as f:
            w = csv.DictWriter(f, fieldnames=['RecipeName','Ingredients','Instructions'])
            w.writeheader()
            w.writerow({'RecipeName': name, 'Ingredients': ingredients, 'Instructions': instructions})
            for rrow in rows:
                w.writerow(rrow)

        # Parse ingredients and instructions before storing
        ing_list = [i.strip() for i in ingredients.split(',') if i.strip()]
        ing_objs = [parse_ingredient_string(i) for i in ing_list]
        steps = [s.strip() for s in re.split(r'\.|\n', instructions) if s.strip()]

        # Insert into admin_dishes (for UI list) with parsed ingredients
        db.admin_dishes.insert_one({
            'name': name,
            'photo': photo_url,
            'ingredients': ingredients,
            'ingredients_parsed': ing_objs,
            'instructions': instructions,
            'steps': steps,
            'added_by': request.admin_user.get('email'),
            'created_at': datetime.datetime.now(datetime.timezone.utc)
        })

        # Also insert into main recipes collection so it appears on main site

        recipe_doc = {
            'name': name,
            'cuisine': 'Indian',
            'time': '',
            'img': photo_url,
            'ingredients': ing_objs,
            'basic_ingredients': [],
            'steps': steps,
            'alternatives': [],
            'base_servings': 2,
            'ingredient_quantities': {}
        }
        insert_ok = True
        insert_err = None
        try:
            recipes_collection.delete_many({'name': {'$regex': f'^{re.escape(name)}$', '$options':'i'}})
            recipes_collection.insert_one(recipe_doc)
        except Exception as _e:
            insert_ok = False
            insert_err = str(_e)
            print('Insert into recipes_collection failed:', insert_err)

        resp = {"success": True, "message": "Recipe approved and saved", "recipe": {"name": name, "ingredients": ingredients, "instructions": instructions, "photo": photo_url}, "insert_ok": insert_ok}
        if not insert_ok:
            resp['warning'] = 'Failed to insert into main recipes collection';
            resp['insert_error'] = insert_err
        return jsonify(resp)
    except Exception as e:
        print('admin_recipe_approve error:', str(e))
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    os.makedirs('static/images', exist_ok=True)
    print("Templates:", os.path.abspath(app.template_folder))

    # Read debug mode from environment variable (default to False for security)
    debug_mode = os.getenv('FLASK_DEBUG', 'false').lower() == 'true'
    port = int(os.getenv('PORT', 5000))

    if debug_mode:
        print('⚠️  WARNING: Debug mode is ENABLED. Do NOT use in production.')

    app.run(debug=debug_mode, port=port)
