# Dynamic Intelligent Ingredient Scaling System
# Works with ANY recipe ingredients from admin-added dishes or CSV
# Scales based on ingredient type detection from ingredient NAME

from fractions import Fraction

def round_qty(val):
    """Round quantity to 2 decimal places, return int if whole number"""
    if isinstance(val, (int, float)):
        v = round(float(val), 2)
        return int(v) if v.is_integer() else v
    return val


def get_ingredient_category(ingredient_name):
    """
    Determine the category for an ingredient based on its name.
    Returns one of: 'linear', 'per_piece', 'sublinear', 'to_taste'
    
    This is used to decide how ingredients scale with servings.
    """
    ing_lower = ingredient_name.lower().strip()
    
    # Per_piece: Count-based items (don't scale much)
    per_piece_keywords = {
        'onion', 'chilli', 'chili', 'garlic', 'clove', 'cardamom', 
        'cinnamon stick', 'bay leaf', 'leaf', 'stick', 'piece', 'pieces',
        'ginger piece', 'potato'
    }
    
    # Sublinear: Cooking fats (scale by factor^0.7)
    sublinear_keywords = {
        'oil', 'ghee', 'butter', 'coconut oil', 'mustard oil', 
        'sesame oil', 'groundnut oil', 'clarified butter'
    }
    
    # To_taste: Personal preference items (don't scale)
    to_taste_keywords = {
        'salt', 'pepper', 'spice', 'masala', 'powder', 'chaat masala',
        'garam masala', 'sambar powder', 'tandoori masala', 'biryani masala',
        'chaat masala', 'amchur', 'fenugreek', 'kasuri', 'lemon juice',
        'lime juice', 'vinegar', 'soy sauce', 'tamarind', 'rose water'
    }
    
    # Check per_piece
    for keyword in per_piece_keywords:
        if keyword in ing_lower:
            return 'per_piece'
    
    # Check sublinear
    for keyword in sublinear_keywords:
        if keyword in ing_lower:
            return 'sublinear'
    
    # Check to_taste
    for keyword in to_taste_keywords:
        if keyword in ing_lower:
            return 'to_taste'
    
    # Default: linear scaling
    return 'linear'


def fraction_to_string(qty):
    """
    Convert a decimal quantity to a readable fraction string.
    E.g., 1.5 -> "1½", 0.75 -> "¾", 2.33 -> "2⅓"
    """
    if isinstance(qty, int) or (isinstance(qty, float) and qty == int(qty)):
        return str(int(qty))
    
    try:
        frac = Fraction(qty).limit_denominator(8)
        whole = frac.numerator // frac.denominator
        remainder = frac.numerator % frac.denominator
        
        if whole == 0 and remainder > 0:
            return f"{remainder}/{frac.denominator}"
        elif whole > 0 and remainder == 0:
            return str(whole)
        elif whole > 0 and remainder > 0:
            return f"{whole} {remainder}/{frac.denominator}"
        else:
            return str(round_qty(qty))
    except:
        return str(round_qty(qty))


def scale_spoon_measurement(qty, unit, factor):
    """
    Scale spoon measurements (tsp, tbsp) intelligently.
    For per_piece or to_taste items that are measured in spoons.
    
    Example: 1 tsp salt for 2 servings
    - 2-4 servings: stay at 1 tsp
    - 6 servings: 1.5 tsp (slight increase)
    - 8 servings: 2 tsp
    - 10 servings: 2.5 tsp
    """
    if not isinstance(qty, (int, float)) or qty == 0:
        return qty, unit
    
    # For servings 1-5 (factor 0.5-2.5), keep same
    if factor <= 2.5:
        return qty, unit
    
    # For servings 6+ (factor > 2.5), scale with gentler curve
    # Use factor^0.5 for spoon measurements (even gentler than 0.7)
    scaled = qty * (factor ** 0.5)
    
    # Convert to fraction for readability
    if unit and unit.lower() in ['tsp', 'tbsp', 'teaspoon', 'tablespoon']:
        scaled = round_qty(scaled)
        frac_str = fraction_to_string(scaled)
        return frac_str, unit
    
    return round_qty(scaled), unit


def scale_per_piece_item(qty, unit, factor, ingredient_name):
    """
    Scale count-based items (onions, chillies, etc.) with descriptive text.
    
    For base=1 onion:
    - factor 1 (2 servings): "1 onion"
    - factor 2 (4 servings): "1 big onion" or "2 small onions"
    - factor 3 (6 servings): "2 onions" or "2 big onions"
    - factor 4 (8 servings): "2 big onions" or "3 onions"
    - factor 5 (10 servings): "3 onions"
    """
    if not isinstance(qty, (int, float)) or qty == 0:
        return qty, unit
    
    ing_lower = ingredient_name.lower()
    
    # Determine base quantity
    base_qty = round_qty(qty)
    
    # For very small factor (1-2.5), use descriptor (big/small)
    if factor <= 1.5:
        # Same serving or slightly more - use "big" descriptor
        new_qty = base_qty
        if unit and unit.lower() == 'piece':
            return f"{new_qty} big {ing_lower}", None
        return f"{new_qty}", f"{unit}"
    
    elif factor <= 2.5:
        # 2× servings
        if base_qty == 1:
            # 1 onion → could be "1 big onion" or "2 small onions"
            # Let's use: 1 big onion if factor < 2, else 2 small onions
            if factor < 2:
                return f"{base_qty} big", unit
            else:
                return f"{base_qty + 1} small", unit
        else:
            # Multiple onions, scale slightly
            new_qty = round_qty(base_qty * (factor ** 0.5))
            return new_qty, unit
    
    elif factor <= 4:
        # 3-4× servings
        new_qty = round_qty(base_qty * (factor ** 0.5))
        if new_qty == base_qty:
            return f"{new_qty} big", unit
        else:
            return f"{new_qty}", unit
    
    else:
        # 5×+ servings
        new_qty = round_qty(base_qty * (factor ** 0.5))
        return new_qty, unit


def scale_ingredient_dynamically(qty, unit, factor, category, ingredient_name):
    """
    Intelligently scale a single ingredient based on its category.
    
    Args:
        qty: Original quantity (number or string)
        unit: Unit of measurement (g, ml, tsp, tbsp, piece, etc.)
        factor: Scaling factor (servings / base_servings)
        category: One of 'linear', 'per_piece', 'sublinear', 'to_taste'
        ingredient_name: Name of ingredient (for descriptions)
    
    Returns:
        (scaled_qty, scaled_unit) tuple
    """
    
    if not isinstance(qty, (int, float)) or qty == 0:
        return qty, unit
    
    # Linear: Normal proportional scaling
    if category == 'linear':
        scaled_qty = round_qty(qty * factor)
        return scaled_qty, unit
    
    # Per_piece: Count-based items
    # Scale with descriptions for reasonable amounts
    elif category == 'per_piece':
        scaled_qty, scaled_unit = scale_per_piece_item(qty, unit, factor, ingredient_name)
        return scaled_qty, scaled_unit
    
    # Sublinear: Cooking fats
    # Scale by factor^0.7 (less needed proportionally at larger scale)
    elif category == 'sublinear':
        scaled_qty = round_qty(qty * (factor ** 0.7))
        return scaled_qty, unit
    
    # To_taste: Salt, spices
    # For measured items (tsp, tbsp), scale gently with factor^0.5
    # Otherwise don't scale
    elif category == 'to_taste':
        if unit and unit.lower() in ['tsp', 'tbsp', 'teaspoon', 'tablespoon']:
            # Spoon-based measurements can scale gently
            scaled_qty, scaled_unit = scale_spoon_measurement(qty, unit, factor)
            return scaled_qty, scaled_unit
        else:
            # Other to_taste items don't scale
            return qty, unit
    
    # Default: treat as linear
    else:
        scaled_qty = round_qty(qty * factor)
        return scaled_qty, unit
