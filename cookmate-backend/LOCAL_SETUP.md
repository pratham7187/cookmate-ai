# 🍳 CookMate - Local Development Setup

This guide will help you run CookMate on your local machine.

## Prerequisites

You need these installed on your computer:

- **Python 3.8 or higher** - [Download](https://www.python.org/downloads/)
- **MongoDB** - [Download Community Edition](https://www.mongodb.com/try/download/community)
- **Git** (optional, but recommended)

---

## Step 1: Verify Prerequisites

### Check Python
Open your terminal/command prompt and run:
```bash
python --version
```
You should see version 3.8 or higher. If not, install Python.

### Check MongoDB
Run:
```bash
mongosh
```
Or on older systems:
```bash
mongo
```

If you see a MongoDB shell prompt, MongoDB is running ✅

If you get "command not found", you need to:
1. Install MongoDB from the link above
2. Start MongoDB service:
   - **Windows**: MongoDB Community Server runs as a service by default
   - **Mac**: `brew services start mongodb-community`
   - **Linux**: `sudo systemctl start mongod`

**Test MongoDB is running:**
```bash
mongosh
> show databases
> exit
```

---

## Step 2: Set Up Python Environment

### On Windows (Command Prompt)
```bash
cd E:\cookmate\cookmate-backend
python -m venv venv
venv\Scripts\activate.bat
```

### On Windows (PowerShell)
```bash
cd E:\cookmate\cookmate-backend
python -m venv venv
venv\Scripts\Activate.ps1
```
*If you get an error about execution policy, run:*
```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
```

### On Mac/Linux
```bash
cd cookmate/cookmate-backend
python3 -m venv venv
source venv/bin/activate
```

**You'll know it worked when your terminal shows `(venv)` at the start:**
```
(venv) E:\cookmate\cookmate-backend>
```

---

## Step 3: Install Dependencies

With your virtual environment **activated**, run:

```bash
pip install --upgrade pip
pip install -r requirements.txt
```

This installs:
- Flask (web framework)
- PyMongo (MongoDB driver)
- flask-cors (for API requests)
- python-dotenv (for environment variables)
- edge-tts (for text-to-speech)
- And more...

**Wait for it to complete.** You should see `Successfully installed...`

---

## Step 4: Configure Environment Variables

### Create your `.env` file

Copy the example file:
```bash
cp .env.example .env
```

This creates a file named `.env` in the `cookmate-backend` folder.

### Edit `.env` file

Open `cookmate-backend/.env` in any text editor and fill in:

```env
# MongoDB - If MongoDB is running locally, this is usually correct
MONGO_URI=mongodb://127.0.0.1:27017/

# Gemini API Key - OPTIONAL for basic functionality
# Get from: https://aistudio.google.com/app/apikeys
# Leave blank if you don't have it yet
GEMINI_API_KEY=

# Admin Settings - For local development only
ADMIN_EMAIL=admin@example.com
ENABLE_ADMIN_SEED=true
DEFAULT_ADMIN_PASS=test123456

# Flask Settings
FLASK_ENV=development
FLASK_DEBUG=true

# CORS Settings - Allow local frontend
ALLOWED_ORIGINS=http://localhost:5000,http://localhost:3000
```

**Save the file.**

---

## Step 5: Start the Application

Make sure:
1. ✅ MongoDB is running
2. ✅ Virtual environment is activated (see `(venv)` in terminal)
3. ✅ You're in the `cookmate-backend` folder

Then run:
```bash
python app.py
```

You should see output like:
```
Templates: /path/to/cookmate-backend/Templates
 * Running on http://127.0.0.1:5000
 * Debug mode: on
```

---

## Step 6: Test Your App

Open your web browser and go to:
- **Main app**: http://localhost:5000/
- **Health check**: http://localhost:5000/api/health

### Expected Results

**Health Check (`/api/health`):**
```json
{
  "status": "healthy",
  "mongodb": "connected",
  "timestamp": "2024-01-01T12:00:00.000000+00:00"
}
```

If MongoDB is not connected, you'll see:
```json
{
  "status": "unhealthy",
  "mongodb": "disconnected",
  "error": "..."
}
```

---

## Troubleshooting

### "Port 5000 is already in use"
Another app is using port 5000. Either:
1. Close the other app, OR
2. Change the port in `app.py` line 2315: `app.run(debug=..., port=5001)`

### "MongoDB connection refused"
- Check MongoDB is running: `mongosh`
- Verify `MONGO_URI` in `.env` matches your MongoDB setup
- Default local MongoDB: `mongodb://127.0.0.1:27017/`

### "Module not found: flask, pymongo, etc."
- Make sure virtual environment is **activated**
- Make sure you ran `pip install -r requirements.txt`
- Try: `pip install flask pymongo flask-cors requests edge-tts python-dotenv`

### "CORS error in browser"
- Check `.env` has correct `ALLOWED_ORIGINS`
- Verify you're using correct URL (http://localhost:5000)

### "Admin user not created"
- Set `ENABLE_ADMIN_SEED=true` in `.env`
- Restart the app: Stop (Ctrl+C) and run `python app.py` again
- After restart, login with: `admin@example.com` / `test123456`

### "Images not loading"
- The app uses images from `cookmate-backend/static/images/`
- Check images exist: Open `cookmate-backend/static/images/` folder
- If missing, download recipe images or use the default Masala_Dosa.jpg

---

## Common Commands

```bash
# Activate virtual environment
# On Windows:
venv\Scripts\activate.bat
# On Mac/Linux:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Run the app
python app.py

# Deactivate virtual environment
deactivate

# Check if MongoDB is running
mongosh

# See all installed packages
pip list
```

---

## Project Structure

```
cookmate-backend/
├── app.py                    # Main Flask application
├── requirements.txt          # Python dependencies
├── .env.example             # Environment variables template
├── .env                     # Your actual environment (don't commit!)
├── scaleIngredients.py      # Recipe scaling logic
├── recipeTemplates.py       # Recipe templates
├── static/                  # Frontend files
│   ├── app.js              # Main SPA JavaScript
│   ├── pantry.js           # Pantry feature JavaScript
│   ├── style.css           # Styling
│   └── images/             # Recipe images
└── Templates/              # HTML templates
    ├── index.html          # Main SPA page
    └── pantry.html         # Pantry page
```

---

## What to Do Next

1. ✅ Run the app locally
2. ✅ Test the /api/health endpoint
3. ✅ Try the web interface
4. ✅ Test adding pantry items
5. ✅ Test recipe search

If everything works, you're ready for deployment!

---

## Need Help?

If you encounter errors:
1. Check the error message carefully
2. Look at the "Troubleshooting" section above
3. Verify MongoDB is running
4. Verify `.env` file has correct values
5. Check `.env` file exists in `cookmate-backend/` folder

Good luck! 🚀
