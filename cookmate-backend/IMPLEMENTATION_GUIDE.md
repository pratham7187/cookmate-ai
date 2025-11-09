# Removed - See SCALING_SYSTEM.md

This file is no longer needed. The system now uses **dynamic scaling** based on ingredient type detection.

**Read**: `SCALING_SYSTEM.md` for documentation on the new approach.

## What Changed

- ❌ Removed: Hardcoded recipe templates (recipeTemplates.py)
- ✅ Kept: Dynamic scaling logic (scaleIngredients.py)
- ✅ Enhanced: Gemini prompt for proper 2-serving quantities
- ✅ Simplified: Works with ANY recipe without templates

This is the correct approach!
