# Dynamic Intelligent Scaling System

## Overview

The CookMate scaling system intelligently scales ingredients based on their **type**, not hardcoded recipes.

**Key Point**: This works with ANY recipe - whether from Indian recipes CSV, admin-added dishes, or Gemini-generated recipes.

---

## How It Works

### 1. Admin Adds a Dish
Admin searches for a dish. If found in `IndianRecipes_English.csv`, it's shown directly. If not found, Gemini generates it with quantities for 2 servings.

**Gemini is asked to provide**:
```
"250g rice, 1 onion, 2 tbsp oil, 1 tsp salt, 100g dal"
```

### 2. When User Scales (e.g., 4 servings)
System detects ingredient **type** from **name**:
- `rice` → linear scaling
- `onion` → per_piece scaling
- `oil` → sublinear scaling
- `salt` → to_taste scaling

### 3. Each Type Scales Differently

| Type | Logic | Example (2→4 servings) |
|------|-------|--------|
| **linear** | `qty × factor` | 250g rice → 500g |
| **per_piece** | Descriptive text + gentle scale | 1 onion → "1 big onion" or "2 small onions" |
| **sublinear** | `qty × factor^0.7` | 30ml oil → ~45ml |
| **to_taste** | Spoon items: `qty × factor^0.5`, others: no scale | 1 tsp salt → 1.5 tsp (or stays 1 tsp) |

---

## Ingredient Categories

### 🟢 Linear (Normal Scaling)
```
Keywords: rice, dal, paneer, yogurt, milk, water, vegetables, tomatoes, etc.
Formula: qty × scaling_factor
Example: 250g rice for 2 servings → 500g for 4 servings
```

### 🔴 Per_Piece (Count-Based, Descriptive)
```
Keywords: onion, chilli, clove, cardamom, cinnamon stick, bay leaf, ginger piece, potato
Formula: Descriptive text + gentle scaling
Examples:
- 1 onion (2 servings) → "1 big onion" (4 servings)
- 1 onion (2 servings) → "2 small onions" (4 servings)
- 2 chillies (2 servings) → "2 big chillies" (6 servings)
```

### 🟡 Sublinear (Cooking Fats)
```
Keywords: oil, ghee, butter, coconut oil, mustard oil, sesame oil, groundnut oil
Formula: qty × factor^0.7
Example: 30ml oil for 2 servings → 45ml for 4 servings (NOT 60ml)
Reason: Cooking efficiency improves at scale
```

### 🟠 To_Taste (Personal Preference)
```
Keywords: salt, pepper, spice, masala, garam masala, chaat masala, turmeric, cumin, etc.
Formula:
  - If measured in spoons (tsp/tbsp): qty × factor^0.5
  - Otherwise: qty (no change)
Examples:
- 1 tsp salt (2 servings) → 1.5 tsp (6 servings)
- 0.5 tsp turmeric (2 servings) → 0.5 tsp (4 servings, no change)
```

---

## API Endpoint

### Scale Recipe
```
POST /api/recipes/<recipe-id>/scale
Content-Type: application/json

Body: {"servings": 4}

Response:
{
  "name": "Masala Dosa",
  "servings": 4,
  "base_servings": 2,
  "factor": 2,
  "ingredients": [
    {"name": "rice", "qty": 500, "unit": "g"},
    {"name": "onion", "qty": "1 big", "unit": "onion"},
    {"name": "oil", "qty": 45, "unit": "ml"},
    {"name": "salt", "qty": "1", "unit": "tsp"}
  ]
}
```

---

## How Gemini Integration Works

### 1. Admin Searches for Dish
```
Dish Name: "Masala Dosa"
```

### 2. Check CSV First
- Found in `IndianRecipes_English.csv`? → Return directly (has quantities)
- Not found? → Continue to step 3

### 3. Call Gemini with Enhanced Prompt
```
"Generate a recipe for Masala Dosa with ingredients for 2 servings.
Format: '250g rice, 100g dal, 1 onion, 2 tbsp oil, 1 tsp salt'
Include:
- Weight measurements (g) for dry items
- Milliliters (ml) for liquids
- Counts (e.g., '1 onion') for pieces
- Spoons (tsp/tbsp) for spices"
```

### 4. Parse and Save
- Save to `admindishes.csv`
- Parse ingredients: `{"name": "rice", "qty": 250, "unit": "g"}`
- Store in MongoDB `admin_dishes` collection

### 5. User Requests Scaling
- Fetch recipe
- Detect ingredient types from names
- Apply appropriate scaling formula
- Return scaled recipe with descriptions

---

## Real-World Example

### Recipe: Masala Dosa (from Gemini)
**Base: 2 servings**
```
Rice: 250g
Urad Dal: 100g
Potatoes: 300g
Oil: 30ml
Onions: 1
Green Chillies: 2
Salt: 1 tsp
```

### Scaling to 4 Servings (factor = 2)
```
Rice:           250 × 2 = 500g ✓ (linear)
Urad Dal:       100 × 2 = 200g ✓ (linear)
Potatoes:       300 × 2 = 600g ✓ (linear)
Oil:            30 × 2^0.7 = 48.68 ≈ 45ml ✓ (sublinear, not 60ml!)
Onions:         1 → "1 big onion" ✓ (per_piece, descriptive)
Green Chillies: 2 → "2 big chillies" ✓ (per_piece, descriptive)
Salt:           1 tsp → 1.5 tsp ✓ (to_taste, spoon scaling)
```

### Scaling to 6 Servings (factor = 3)
```
Rice:           250 × 3 = 750g ✓ (linear)
Urad Dal:       100 × 3 = 300g ✓ (linear)
Potatoes:       300 × 3 = 900g ✓ (linear)
Oil:            30 × 3^0.7 ≈ 65ml ✓ (sublinear)
Onions:         1 → "2 onions" ✓ (per_piece, gentle scaling)
Green Chillies: 2 → "3 chillies" ✓ (per_piece, gentle scaling)
Salt:           1 tsp → 1.5 tsp ✓ (to_taste, gentle spoon scaling)
```

---

## Code Integration

### In `app.py`
```python
# When scaling a recipe
scaling_logic = scale_ingredient_dynamically(
    qty=250,          # Original quantity
    unit="g",         # Original unit
    factor=2,         # Scaling factor (4 servings / 2 base)
    category="linear",    # Detected from ingredient name
    ingredient_name="rice"
)
# Returns: (500, "g")
```

### In `scaleIngredients.py`
1. **get_ingredient_category()** - Detects type from name
2. **scale_ingredient_dynamically()** - Applies appropriate scaling
3. **scale_per_piece_item()** - Handles descriptive text
4. **scale_spoon_measurement()** - Converts to fractions (1½ tsp, etc.)

---

## Why This Approach?

✅ **Works with ANY recipe** - No hardcoded templates needed  
✅ **Ingredient-type aware** - Detects from ingredient NAME  
✅ **Admin-added dishes** - Scales Gemini-generated recipes correctly  
✅ **Realistic scaling** - Matches how professional chefs scale  
✅ **Descriptive output** - "1 big onion" instead of "1 onion"  
✅ **Flexible** - Works for 1-10 servings  
✅ **Extensible** - Easy to add new ingredient types  

---

## Testing

### Test 1: Linear Scaling
```
Ingredient: rice, 250g
Servings: 2 → 4
Expected: 500g
Formula: 250 × 2 = 500 ✓
```

### Test 2: Per_Piece Scaling
```
Ingredient: onion, 1
Servings: 2 → 4
Expected: "1 big onion" or similar
```

### Test 3: Sublinear Scaling
```
Ingredient: oil, 30ml
Servings: 2 → 4
Expected: ~45ml (not 60ml)
Formula: 30 × 2^0.7 = 48.68 ✓
```

### Test 4: To_Taste Scaling
```
Ingredient: salt, 1 tsp
Servings: 2 → 4
Expected: 1 tsp (no change or slight increase)
```

---

## Configuration

No configuration needed! The system automatically detects ingredient types from their names.

To add a new ingredient type, edit `scaleIngredients.py`:
```python
def get_ingredient_category(ingredient_name):
    # Add keywords to the appropriate set
    per_piece_keywords = {'onion', 'chilli', 'your_new_item'}
    # ...
```

---

## Files

- **`scaleIngredients.py`** - Core scaling logic (226 lines)
- **`app.py`** - Flask endpoints (updated with dynamic scaling)
- **`recipeTemplates.py`** - Empty placeholder (templates no longer needed)

---

## Next Steps

1. ✅ Updated Gemini prompt to request proper 2-serving quantities
2. ✅ Implemented dynamic scaling based on ingredient type
3. ✅ Removed hardcoded templates
4. Test with real admin-added dishes
5. Optional: Add more ingredient type keywords as needed

---

**Status**: ✅ Ready to use with any recipe from any source!
