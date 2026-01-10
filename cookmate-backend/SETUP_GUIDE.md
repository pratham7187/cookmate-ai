# CookMate Setup & Running Guide

**CookMate** is an AI-powered voice-guided recipe assistant that helps you find recipes based on your pantry items and cook with voice guidance.

## Quick Start

### Prerequisites
- Python 3.8+
- MongoDB running locally or accessible remotely
- API keys for optional services (Gemini API, OpenAI)

### 1. Install Dependencies

```bash
# Navigate to the backend folder
cd cookmate-backend

# Create a virtual environment (recommended)
python -m venv venv

# Activate virtual environment
# On Windows:
venv\Scripts\activate
# On macOS/Linux:
source venv/bin/activate

# Install required dependencies
pip install -r requirements.txt
```

### 2. Configure Environment Variables

Copy the example .env file and fill in your actual API keys:

```bash
# Copy the template
cp .env.example .env

# Edit .env with your actual values
# IMPORTANT: Do NOT commit .env with real API keys to git!
```

**Required Environment Variables:**

| Variable | Description | Example |
|----------|-------------|---------|
| `GEMINI_API_KEY` | Google Gemini API key for recipe generation | Get from [aistudio.google.com](https://aistudio.google.com/app/apikeys) |
| `MONGO_URI` | MongoDB connection string | `mongodb://127.0.0.1:27017/` |
| `ADMIN_EMAIL` | Admin email | `admin@example.com` |

**Security Configuration (Optional but Recommended):**

| Variable | Description | Default | Example |
|----------|-------------|---------|---------|
| `ENABLE_ADMIN_SEED` | Enable seeding default admin user | `false` | Set to `true` only for development |
| `DEFAULT_ADMIN_PASS` | Admin password (REQUIRED if `ENABLE_ADMIN_SEED=true`) | None | Use a strong password |
| `FLASK_DEBUG` | Enable Flask debug mode (DANGER: Do NOT use in production) | `false` | Set to `true` only for development |
| `ALLOWED_ORIGINS` | CORS allowed origins | `http://localhost:5000,http://localhost:3000,https://*.builder.io` | Comma-separated URLs |

**Optional Environment Variables:**

```bash
# Local Speech-to-Text Server (requires stt_server.py running)
LOCAL_STT_URL=http://127.0.0.1:9000/transcribe

# Text-to-Speech voice (edge-tts)
EDGE_TTS_VOICE=en-US-JennyNeural
```

### 3. Start MongoDB

**Option A: Local MongoDB**

```bash
# Install MongoDB Community Edition, then start the service
# On Windows:
net start MongoDB

# On macOS (with Homebrew):
brew services start mongodb-community

# On Linux:
sudo systemctl start mongod
```

**Option B: MongoDB Atlas (Cloud)**

Update `MONGO_URI` in `.env`:
```
MONGO_URI=mongodb+srv://username:password@cluster.mongodb.net/cookmate?retryWrites=true&w=majority
```

### 4. Run the Flask Backend

```bash
# Make sure you're in cookmate-backend folder and venv is activated
python app.py
```

The server will start at `http://localhost:5000`

### 5. Access the Web App

Open your browser and navigate to:
```
http://localhost:5000/
```

## Features

### 🥘 Pantry Management
- Add ingredients with expiry dates
- Automatically calculate ingredient expirations
- Remove individual items or clear entire pantry

### 🔍 Recipe Matching
- Find recipes matching your pantry ingredients
- View match percentage and missing ingredients
- Get substitution suggestions

### 🤖 AI Recipe Generation
- Generate recipes using Gemini AI based on available ingredients
- Create custom recipes for your dietary preferences
- Alternative ingredient suggestions

### 🎤 Voice-Guided Cooking
- Step-by-step voice instructions
- Voice recognition for "done" confirmation
- Handle missing ingredients with substitutions
- Cook feedback (salt level, spice level)

### 🛒 Shopping List
- Add missing ingredients to shopping list
- Check off items as you shop
- Track ingredients from multiple recipes

## Optional Features

### Local Speech-to-Text (STT)

If you want to use local speech recognition instead of browser APIs:

1. **Install additional dependencies:**
   ```bash
   pip install fastapi uvicorn faster-whisper torch
   ```

2. **Run the STT server in a separate terminal:**
   ```bash
   python stt_server.py
   ```

3. **Update your .env:**
   ```
   LOCAL_STT_URL=http://127.0.0.1:9000/transcribe
   ```

### Fuzzy Recipe Search

The `cook.py` module provides fuzzy recipe matching:

1. **Install data science dependencies:**
   ```bash
   pip install pandas scikit-learn
   ```

2. **The feature will automatically enable** when dependencies are installed

## Project Structure

```
cookmate-backend/
├── app.py                          # Main Flask application
├── scaleIngredients.py            # Ingredient scaling utilities
├── recipeTemplates.py             # Recipe template system
├── stt_server.py                  # Optional: Speech-to-Text server
├── requirements.txt               # Python dependencies
├── .env.example                   # Environment variable template
├── .env                           # Your actual env vars (DO NOT COMMIT)
│
├── static/
│   ├── app.js                    # Frontend SPA logic
│   ├── pantry.js                 # Pantry & cooking module
│   ├── style.css                 # Styles
│   └── uploads/                  # User-uploaded images
│
└── Templates/
    └── index.html                # Main single-page app HTML
```

## API Endpoints

### Health & Status
- `GET /api/health` - Check server health and MongoDB connection status

### Recipes
- `GET /api/recipes` - List all recipes
- `GET /api/recipes/<id>` - Get recipe details
- `GET /api/recipes/<id>/scale` - Scale recipe ingredients

### Pantry
- `GET /api/pantry` - Get user's pantry items
- `POST /api/pantry` - Add ingredient
- `DELETE /api/pantry/<id>` - Remove ingredient
- `POST /api/pantry/match` - Find matching recipes
- `POST /api/pantry/generate-recipe` - Generate recipe using Gemini AI

### Authentication
- `POST /api/auth/register` - Register new user
- `POST /api/auth/login` - Login user
- `GET /api/auth/me` - Get current user info
- `POST /api/auth/logout` - Logout

### Admin
- `POST /api/admin/upload-recipes` - Upload recipes from CSV
- `GET /api/admin/search` - Search recipes (admin)
- `POST /api/admin/recipes/approve` - Approve admin recipe
- `POST /api/admin/dishes/publish` - Publish admin dish

## Troubleshooting

### "MongoDB connection refused"
- Ensure MongoDB is running
- Check `MONGO_URI` in `.env` is correct
- Try: `mongosh` to test MongoDB connection

### "API key not found"
- Check `.env` file exists in `cookmate-backend/`
- Verify environment variable names match exactly
- Restart Flask server after changing .env

### "Missing dependencies" (cook.py or STT)
- These features are optional
- Install `pandas scikit-learn` for fuzzy search
- Install `fastapi uvicorn faster-whisper` for local STT

### "Port already in use"
```bash
# Change port in app.py:
app.run(debug=True, host='0.0.0.0', port=5001)
```

## Development Tips

### Enable Debug Mode
- Already enabled in `app.py` (`debug=True`)
- Flask will auto-reload on code changes

### Check Logs
- Console output shows all requests and errors
- Check browser console (F12) for frontend errors

### Database Inspection
```bash
# Connect to MongoDB and inspect data
mongosh
use cookmate  # or your database name
db.admin_dishes.find()
db.users.find()
```

## Production Deployment

### Before deploying:
1. ✅ Set `debug=False` in `app.py`
2. ✅ Generate strong admin password
3. ✅ Store API keys securely (use environment variables, not .env)
4. ✅ Use a production WSGI server (Gunicorn, uWSGI)
5. ✅ Set up HTTPS/SSL certificate
6. ✅ Configure MongoDB with authentication

### Example production server:
```bash
pip install gunicorn
gunicorn -w 4 -b 0.0.0.0:5000 app:app
```

## Security Notes

⚠️ **IMPORTANT:**
- **NEVER commit `.env` file** with real API keys to git
- Keep API keys in `.gitignore`
- Rotate exposed API keys immediately
- Use strong admin passwords
- Disable debug mode in production
- Validate all user inputs on backend

## Support & Troubleshooting

For issues or questions:
1. Check logs in terminal console
2. Verify MongoDB is running
3. Check `.env` configuration
4. Review error messages in browser console (F12)
5. Ensure all dependencies are installed: `pip list`

## License

[Add your license information here]

## Version

App Version: 1.0.0
Last Updated: 2024
