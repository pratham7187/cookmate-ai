# 🏃 CookMate - Quick Commands

Copy-paste these commands to get things done faster.

## 🚀 First Time Setup

```bash
# Navigate to backend
cd cookmate-backend

# Create virtual environment
python -m venv venv

# Activate venv (CHOOSE ONE)
# Windows CMD:
venv\Scripts\activate.bat
# Windows PowerShell:
venv\Scripts\Activate.ps1
# Mac/Linux:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Create .env file
cp .env.example .env

# Start MongoDB (in another terminal)
mongosh

# Run the app (back in venv terminal)
python app.py
```

---

## 🔄 Regular Development

```bash
# Activate virtual environment
# Windows:
venv\Scripts\activate.bat
# Mac/Linux:
source venv/bin/activate

# Start the app
python app.py

# Access the app
# Browser: http://localhost:5000
# Health check: http://localhost:5000/api/health

# Deactivate venv when done
deactivate
```

---

## 🐞 Testing & Debugging

```bash
# Test MongoDB connection
mongosh

# Check Python version
python --version

# See all installed packages
pip list

# Install specific package
pip install package-name

# See what's in .env
cat .env

# Check if port 5000 is in use
# Windows:
netstat -ano | findstr :5000
# Mac/Linux:
lsof -i :5000
```

---

## 📦 Virtual Environment Management

```bash
# Activate (Windows CMD)
venv\Scripts\activate.bat

# Activate (Windows PowerShell)
venv\Scripts\Activate.ps1

# Activate (Mac/Linux)
source venv/bin/activate

# Deactivate (any OS)
deactivate

# Delete virtual environment (if needed)
# Windows:
rmdir /s venv
# Mac/Linux:
rm -rf venv
```

---

## 🔑 Environment Variables

### Check if .env file exists
```bash
ls .env
```

### Create .env from template
```bash
cp .env.example .env
```

### View .env contents
```bash
cat .env
```

### Edit .env
- Open `.env` in any text editor
- Change values
- Save
- Restart `python app.py`

---

## 🎯 Common Issues & Fixes

### "Port 5000 already in use"
```bash
# Change port in .env
echo "PORT=5001" >> .env

# Or kill the process using port 5000
# Windows:
taskkill /PID <PID> /F
# Mac/Linux:
kill -9 <PID>
```

### "MongoDB connection refused"
```bash
# Start MongoDB
mongosh
```

### "pip command not found"
```bash
# Use python -m pip instead
python -m pip install -r requirements.txt
```

### "venv not activated"
```bash
# Double-check activation command
# Windows:
venv\Scripts\activate.bat
# Mac/Linux:
source venv/bin/activate
```

### "Fresh install - start over"
```bash
# Delete venv
# Windows:
rmdir /s venv
# Mac/Linux:
rm -rf venv

# Start fresh
python -m venv venv
# (activate venv)
pip install -r requirements.txt
```

---

## 📱 API Testing

```bash
# Test health endpoint
curl http://localhost:5000/api/health

# Or in browser:
http://localhost:5000/api/health

# Expected response:
# {
#   "status": "healthy",
#   "mongodb": "connected",
#   "timestamp": "..."
# }
```

---

## 🚀 Before Deployment

```bash
# Update .env for production
# Change:
FLASK_DEBUG=false
ENABLE_ADMIN_SEED=false
# And update:
GEMINI_API_KEY=your_actual_key
MONGO_URI=your_production_mongodb
ALLOWED_ORIGINS=yourdomain.com

# Make sure requirements.txt is up to date
pip freeze > requirements.txt

# Test the app one more time
python app.py
```

---

## 📝 Notes

- Always activate venv before installing packages
- Always activate venv before running the app
- Keep MongoDB running in a separate terminal
- Don't commit `.env` file to git
- Use `.env.example` as a template
- Restart the app after changing `.env`

---

## 🆘 Still Stuck?

1. Check [GETTING_STARTED.md](GETTING_STARTED.md)
2. Check [LOCAL_SETUP.md](LOCAL_SETUP.md)
3. Read error messages carefully
4. Check if MongoDB is running
5. Verify `.env` file exists and has correct values
