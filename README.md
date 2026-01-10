# CookMate 🍳

**An AI-powered, voice-guided recipe assistant for discovering and cooking recipes based on your available ingredients.**

![CookMate · AI Voice Chef](https://img.shields.io/badge/CookMate-AI%20Voice%20Chef-blue)

## 🌟 Features

- **📱 Pantry Management** - Track your ingredients and expiry dates
- **🔍 Smart Recipe Matching** - Find recipes based on what you have
- **🤖 AI Recipe Generation** - Generate custom recipes using Gemini AI
- **🎤 Voice-Guided Cooking** - Get step-by-step voice instructions while cooking
- **🎙️ Voice Recognition** - Confirm steps by speaking "done"
- **🛒 Shopping List** - Track missing ingredients across recipes
- **⚙️ Admin Dashboard** - Manage recipe database via CSV

## 🚀 Quick Start

### Prerequisites
- Python 3.8+
- MongoDB
- Modern web browser with microphone access

### Installation

⚠️ **For complete step-by-step instructions, see [LOCAL_SETUP.md](cookmate-backend/LOCAL_SETUP.md)**

```bash
# 1. Navigate to backend
cd cookmate-backend

# 2. Create virtual environment
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate

# 3. Install dependencies
pip install -r requirements.txt

# 4. Configure environment
cp .env.example .env
# Edit .env with your API keys

# 5. Run the server
python app.py
```

The app will be available at `http://localhost:5000`

**Test it:** Visit http://localhost:5000/api/health to verify MongoDB connection

## 📋 Required Configuration

Create a `.env` file with:

```bash
# Get from https://aistudio.google.com/app/apikeys
GEMINI_API_KEY=your_key_here

# MongoDB (local or cloud)
MONGO_URI=mongodb://127.0.0.1:27017/

# Admin credentials
DEFAULT_ADMIN_PASS=your_secure_password
ADMIN_EMAIL=admin@example.com
```

See [SETUP_GUIDE.md](cookmate-backend/SETUP_GUIDE.md) for detailed setup instructions.

## 📚 Project Structure

```
cookmate/
├── cookmate-backend/          # Flask backend server
│   ├── app.py                # Main application
│   ├── requirements.txt       # Dependencies
│   ├── SETUP_GUIDE.md        # Detailed setup instructions
│   ├── static/               # Frontend files
│   │   ├── app.js            # Main SPA logic
│   │   ├── pantry.js         # Pantry & cooking features
│   │   └── style.css         # Styles
│   └── Templates/
│       └── index.html        # Single-page app
│
├── training/                  # Data & ML utilities
│   ├── IndianRecipes_English.csv  # Recipe database
│   ├── cook.py               # Fuzzy recipe search
│   └── adminrecipe.csv       # Admin recipes
│
└── README.md                 # This file
```

## 🎯 How It Works

### 1. Add Ingredients (Pantry)
- Add items you have at home
- Set expiry dates (auto-calculated)

### 2. Find Recipes
- Click "Find Matching Recipes"
- App finds recipes with your ingredients
- See match percentage and missing items

### 3. Get Substitutions
- Choose to skip missing items (add to shopping list)
- Or use available substitutes

### 4. Cook with Voice
- Get step-by-step voice instructions
- Say "done" when each step is complete
- Voice recognition guides you through the recipe

### 5. Provide Feedback
- Rate salt and spice levels
- Help improve recipe suggestions

## 🔧 Features in Detail

### Pantry Management
- Add multiple ingredients at once (comma-separated)
- Set custom expiry dates
- Remove individual items or clear pantry

### Recipe Matching
- Fuzzy matching algorithm finds best recipes
- Shows match percentage
- Lists missing and available ingredients
- Suggests ingredient substitutions

### AI Recipe Generation (Requires Gemini API)
- Generate recipes from available ingredients
- Custom alternatives provided
- Full ingredient list and steps

### Voice Cooking Mode
- Read recipe steps aloud (text-to-speech)
- Listen for voice commands ("done", "repeat")
- Display ingredients and current step
- Show missing/substituted items
- Collect cooking feedback

### Shopping List
- Add missing ingredients from recipes
- Check off items while shopping
- Persistent across sessions

## 🛠️ Optional Features

### Local Speech-to-Text
Install and run for offline STT:
```bash
pip install faster-whisper fastapi uvicorn
python stt_server.py
# Update LOCAL_STT_URL in .env
```

### Fuzzy Recipe Search
Install for enhanced recipe matching:
```bash
pip install pandas scikit-learn
```

## 🔐 Security

**⚠️ IMPORTANT:**
- `.env` file is in `.gitignore` - NEVER commit with real API keys
- Use `.env.example` as a template
- Rotate API keys if accidentally exposed
- Keep admin passwords secure
- Disable debug mode in production

## 📱 Browser Compatibility

- Chrome/Brave: ✅ Full support (Web Speech API + Audio)
- Firefox: ✅ Full support
- Safari: ⚠️ Limited voice recognition
- Edge: ✅ Full support

**Microphone permission required for voice features**

## 🐛 Troubleshooting

### MongoDB Connection Error
```bash
# Check MongoDB is running
mongosh  # or mongo for older versions
```

### API Keys Not Working
- Verify `.env` file exists in `cookmate-backend/`
- Ensure variable names match exactly
- Restart Flask after changing .env

### Voice Features Not Working
- Check browser microphone permissions
- Verify HTTPS/localhost (Web API requirement)
- Try refreshing the page

### Port Already in Use
Change port in `app.py`:
```python
app.run(debug=True, port=5001)
```

## 📖 Documentation

- [Setup Guide](cookmate-backend/SETUP_GUIDE.md) - Detailed installation & configuration
- [API Documentation](cookmate-backend/API_TEST_GUIDE.md) - API endpoint reference
- [Implementation Guide](cookmate-backend/IMPLEMENTATION_GUIDE.md) - System architecture

## 🤝 Contributing

1. Create a feature branch
2. Make your changes
3. Test thoroughly
4. Submit a pull request

## 📝 License

[Add your license here]

## 👨‍💻 Author

CookMate - AI Voice-Guided Recipe Assistant

## 🚀 Roadmap

- [ ] Mobile app version
- [ ] Multi-language support
- [ ] Dietary restrictions filtering
- [ ] Nutrition tracking
- [ ] User-contributed recipes
- [ ] Social sharing features
- [ ] Advanced meal planning

## 📞 Support

For issues or questions:
1. Check [SETUP_GUIDE.md](cookmate-backend/SETUP_GUIDE.md)
2. Review error logs in terminal
3. Check browser console (F12)
4. Verify MongoDB is running
5. Ensure .env is configured

---

**Enjoy cooking with CookMate! 🎉**
