# 🚀 CookMate - Getting Started Checklist

Follow these steps in order to get CookMate running on your computer.

## ✅ Pre-flight Check

- [ ] I have **Python 3.8+** installed (`python --version`)
- [ ] I have **MongoDB** installed and running (`mongosh`)
- [ ] I have **Git** (optional but recommended)
- [ ] I'm in the **cookmate-backend** folder

---

## ✅ Setup Steps (Do These IN ORDER)

### Step 1: Create Virtual Environment
```bash
python -m venv venv
```

**Then activate it:**

**Windows (Command Prompt):**
```bash
venv\Scripts\activate.bat
```

**Windows (PowerShell):**
```bash
venv\Scripts\Activate.ps1
```

**Mac/Linux:**
```bash
source venv/bin/activate
```

**Check:** You should see `(venv)` at the start of your terminal prompt.

---

### Step 2: Install Dependencies
```bash
pip install --upgrade pip
pip install -r requirements.txt
```

**Check:** You should see "Successfully installed..."

---

### Step 3: Create .env File
```bash
cp .env.example .env
```

**Then edit the `.env` file with these values:**
```
MONGO_URI=mongodb://127.0.0.1:27017/
GEMINI_API_KEY=
ADMIN_EMAIL=admin@example.com
ENABLE_ADMIN_SEED=true
DEFAULT_ADMIN_PASS=test123456
FLASK_ENV=development
FLASK_DEBUG=true
ALLOWED_ORIGINS=http://localhost:5000,http://localhost:3000
```

**Save the file.**

---

### Step 4: Verify MongoDB is Running

Open a new terminal and run:
```bash
mongosh
```

**Check:** You should see a MongoDB prompt. Then type `exit` to quit.

---

### Step 5: Start the Application

In your original terminal (where you activated the venv), run:
```bash
python app.py
```

**Check:** You should see:
```
Templates: /path/to/cookmate-backend/Templates
 * Running on http://127.0.0.1:5000
 * Press CTRL+C to quit
```

---

## ✅ Verify It Works

### Test 1: Open the App
Open your browser and go to:
```
http://localhost:5000/
```

You should see the CookMate interface. ✅

### Test 2: Check API Health
Go to:
```
http://localhost:5000/api/health
```

You should see:
```json
{
  "status": "healthy",
  "mongodb": "connected",
  "timestamp": "2024-01-01T12:00:00+00:00"
}
```

If MongoDB is not running, it will show "disconnected". ✅

### Test 3: Try the Pantry
1. Click "Pantry" in the navigation
2. Add an ingredient (e.g., "rice")
3. Click "Add"

You should see your ingredient in the list. ✅

### Test 4: Try Login
1. Click "Login"
2. Use these credentials:
   - **Email:** `admin@example.com`
   - **Password:** `test123456`

---

## 🐛 Troubleshooting

### "MongoDB connection refused"
- Check MongoDB is running: `mongosh`
- If MongoDB is not running, start it first
- Windows: MongoDB should start automatically
- Mac: `brew services start mongodb-community`

### "Port 5000 already in use"
- Change the port in `.env`: Add `PORT=5001`
- Or close the other application using port 5000

### "venv command not found" (Windows)
- Try: `python -m venv venv` (instead of just `venv`)

### "(venv) not showing in terminal"
- Make sure you ran the activation script
- Windows CMD: `venv\Scripts\activate.bat`
- Windows PowerShell: `venv\Scripts\Activate.ps1`
- Mac/Linux: `source venv/bin/activate`

### "ModuleNotFoundError: No module named 'flask'"
- Make sure venv is activated (check for `(venv)` prefix)
- Run: `pip install -r requirements.txt`

### Images not loading on website
- Check the `cookmate-backend/static/images/` folder exists
- Images should be there already
- If missing, check the file explorer

---

## 📋 What Each File Does

```
cookmate-backend/
├── app.py                      # Main Flask application (run this!)
├── requirements.txt            # Python packages to install
├── .env                        # Your configuration (don't commit)
├── .env.example               # Template for configuration
├── LOCAL_SETUP.md             # Detailed setup guide
├── GETTING_STARTED.md         # This file
├── static/
│   ├── app.js                 # Main website logic
│   ├── pantry.js              # Pantry feature
│   ├── style.css              # Styling
│   └── images/                # Recipe images
└── Templates/
    └── index.html             # Main HTML page
```

---

## 🎯 Next Steps

Once everything is working:

1. **Explore the app:**
   - Add pantry items
   - Search for recipes
   - Try voice mode (if your browser supports it)

2. **Get Gemini API key** (optional, for AI features):
   - Go to: https://aistudio.google.com/app/apikeys
   - Add the key to `.env` as `GEMINI_API_KEY`

3. **Test Admin features:**
   - Login with admin@example.com / test123456
   - Click "Admin" to manage recipes

4. **When ready to deploy:**
   - See README.md for hosting options
   - Remove test credentials from `.env`
   - Set `FLASK_DEBUG=false`

---

## 🆘 Still Having Issues?

1. Check the error message in the terminal
2. Read the error carefully
3. Look at "Troubleshooting" section above
4. Check [LOCAL_SETUP.md](LOCAL_SETUP.md) for more details

---

## ✨ You're All Set!

If you've followed all steps and everything works, congratulations! 🎉

Your CookMate app is running locally at **http://localhost:5000**

Enjoy! 🍳
