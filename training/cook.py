# cook.py — Terminal-only recipe finder (improved ranking + disambiguation)
# Requires: pandas, scikit-learn

import sys
import os
import pandas as pd
from typing import Optional, Dict, List, Any
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity


# Get the directory where this script is located
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

# Config - use absolute paths based on script location
DATA_PATH = os.path.join(_SCRIPT_DIR, "IndianRecipes_English.csv")
ADMIN_PATH = os.path.join(_SCRIPT_DIR, "adminrecipe.csv")
MIN_CONFIDENCE = 0.25        # minimum score to accept best match
DISAMBIGUATE_TOP_K = 5       # how many options to show if unsure


# -----------------------------
# Load Dataset
# -----------------------------
if not os.path.exists(DATA_PATH):
    print(f"❌ Dataset not found: {DATA_PATH}\nPlace the CSV next to cook.py or update DATA_PATH.")
    sys.exit(1)

base = pd.read_csv(DATA_PATH, encoding="utf-8")
base.columns = [c.strip().lower() for c in base.columns]
if "recipe_name" not in base.columns and "recipename" in base.columns:
    base = base.rename(columns={"recipename": "recipe_name"})

required = {"recipe_name", "ingredients", "instructions"}
missing = [c for c in required if c not in base.columns]
if missing:
    print(f"❌ CSV missing required columns: {missing}")
    sys.exit(1)

# Optional admin CSV
if os.path.exists(ADMIN_PATH):
    admin = pd.read_csv(ADMIN_PATH, encoding="utf-8")
    admin.columns = [c.strip().lower() for c in admin.columns]
    if "recipe_name" not in admin.columns and "recipename" in admin.columns:
        admin = admin.rename(columns={"recipename": "recipe_name"})
    admin = admin.dropna(subset=["recipe_name", "ingredients", "instructions"]).reset_index(drop=True)
    # Prefer admin entries by placing them first and dropping duplicates
    data = pd.concat([admin, base], ignore_index=True)
    data = data.drop_duplicates(subset=["recipe_name"], keep="first").reset_index(drop=True)
else:
    data = base.copy().reset_index(drop=True)

# drop empty rows
data = data.dropna(subset=["recipe_name", "ingredients", "instructions"]).reset_index(drop=True)

# coerce to string
data["recipe_name"] = data["recipe_name"].astype(str)
data["ingredients"] = data["ingredients"].astype(str)
data["instructions"] = data["instructions"].astype(str)


# -----------------------------
# Vectorizers (name-focused + combined)
# -----------------------------
# Name-only text (include bigrams to capture phrases like "butter chicken")
name_text = data["recipe_name"]
vectorizer_name = TfidfVectorizer(ngram_range=(1, 2))
X_name = vectorizer_name.fit_transform(name_text)

# Name + ingredients (helps when user types ingredient-ish queries)
combined_text = data["recipe_name"] + " " + data["ingredients"]
vectorizer_full = TfidfVectorizer()
X_full = vectorizer_full.fit_transform(combined_text)


# -----------------------------
# Helpers
# -----------------------------
def _tokenize_lower(s: str) -> List[str]:
    return [t for t in s.lower().split() if t.isalpha() or t.replace("-", "").isalpha()]


def _split_ingredients(raw: str) -> List[str]:
    raw = raw.replace("\n", ",")
    parts = [p.strip(" •\t\r ") for p in raw.split(",")]
    return [p for p in parts if p]


def _split_steps(raw: str) -> List[str]:
    raw = raw.replace("\n", " ")
    parts = [p.strip() for p in raw.split(".")]
    return [p for p in parts if p]


def _score_candidates(query: str):
    """Return list of tuples (final_score, row_index, recipe_name), best first."""
    q_clean = query.strip().lower()
    if not q_clean:
        return []

    q_tokens = _tokenize_lower(q_clean)

    qn = vectorizer_name.transform([q_clean])
    qf = vectorizer_full.transform([q_clean])

    s_name = cosine_similarity(qn, X_name)[0]
    s_full = cosine_similarity(qf, X_full)[0]

    exact_phrase = q_clean
    scores = []
    for i, nm in enumerate(name_text):
        nm_l = nm.lower()
        name_tokens = set(_tokenize_lower(nm_l))

        # Token overlap fraction (in NAME only)
        overlap = len([t for t in q_tokens if t in name_tokens])
        overlap_frac = overlap / max(1, len(q_tokens))

        # Bonus if exact phrase appears in recipe name (captures "butter chicken")
        phrase_bonus = 0.6 if exact_phrase and exact_phrase in nm_l else 0.0

        # Example heuristic: demote peanut-butter variants if user wants butter chicken
        penalty = 0.0
        if "butter chicken" in exact_phrase and "peanut butter" in nm_l:
            penalty = 0.5

        # Weight name similarity higher; keep some weight for combined text
        final = (0.65 * s_name[i]) + (0.25 * s_full[i]) + (0.10 * overlap_frac) + phrase_bonus - penalty
        scores.append((float(final), i, nm))

    scores.sort(key=lambda x: x[0], reverse=True)
    return scores


def _row_to_recipe(idx: int) -> Dict[str, Any]:
    row = data.iloc[idx]
    return {
        "name": str(row["recipe_name"]).strip(),
        "ingredients_list": _split_ingredients(str(row["ingredients"])),
        "steps_list": _split_steps(str(row["instructions"]))
    }


def find_best_recipe(query: str,
                     min_confidence: float = MIN_CONFIDENCE,
                     disambiguate_top_k: int = DISAMBIGUATE_TOP_K) -> Optional[Dict[str, Any]]:
    """
    Returns:
      - dict {name, ingredients_list, steps_list} if confident
      - dict {"_disambiguate": [{name, score, index}, ...]} if unsure
      - None if nothing reasonable
    """
    q_clean = query.strip().lower()
    # Prefer exact name match (case-insensitive) to avoid wrong variants
    exact_idx = None
    for i, nm in enumerate(data["recipe_name"]):
        if str(nm).strip().lower() == q_clean:
            exact_idx = i
            break
    if exact_idx is not None:
        return _row_to_recipe(exact_idx)

    ranked = _score_candidates(query)
    if not ranked:
        return None

    best_score, best_idx, best_name = ranked[0]
    q_tokens = _tokenize_lower(query)
    name_tokens = set(_tokenize_lower(str(best_name)))

    # If user provided >=2 words, require all to appear in the recipe NAME for acceptance
    required_ok = True
    if len(q_tokens) >= 2:
        required_ok = all(t in name_tokens for t in q_tokens)

    if best_score >= min_confidence and required_ok:
        return _row_to_recipe(best_idx)

    # else provide short pick list
    options = [{
        "name": str(nm),
        "score": round(sc, 3),
        "index": int(idx)
    } for sc, idx, nm in ranked[:disambiguate_top_k]]
    return {"_disambiguate": options}


def print_recipe(recipe: Dict[str, Any]) -> None:
    if "_disambiguate" in recipe:
        print("\nMultiple close matches — pick one:")
        for j, opt in enumerate(recipe["_disambiguate"], 1):
            print(f"  {j}. {opt['name']}  (score {opt['score']})")
        print("Type the number to choose, or refine your query.")
        return

    print(f"\n✅ Recipe: {recipe['name']}\n")
    print("🧾 Ingredients:")
    for ing in recipe["ingredients_list"]:
        print(f"  • {ing}")
    print("\n👩‍🍳 Steps:")
    for i, step in enumerate(recipe["steps_list"], 1):
        print(f"  {i}. {step}")
    print()


# -----------------------------
# Main (CLI + Interactive)
# -----------------------------
def main():
    # CLI mode: python cook.py "masala dosa"
    if len(sys.argv) > 1:
        query = " ".join(sys.argv[1:]).strip()
        result = find_best_recipe(query)
        if result is None:
            print("❌ Couldn't find a close match. Try a more specific name.")
            sys.exit(1)
        if "_disambiguate" in result:
            # auto-pick the top if called in CLI mode
            idx = result["_disambiguate"][0]["index"]
            print_recipe(_row_to_recipe(idx))
        else:
            print_recipe(result)
        sys.exit(0)

    # Interactive mode
    print("AI Cook (terminal mode). Type a recipe name, or 'exit' to quit.")
    while True:
        query = input("\n> ").strip()
        if query.lower() in {"exit", "quit"}:
            break
        if not query:
            print("Please type a recipe name (e.g., 'paneer butter masala').")
            continue

        result = find_best_recipe(query)
        if result is None:
            print("❌ No close match. Try adding 2–3 keywords (e.g., 'butter chicken makhani').")
            continue

        if "_disambiguate" in result:
            print_recipe(result)
            choice = input("> choose # or type new query: ").strip()
            if choice.isdigit():
                k = int(choice)
                opts = result["_disambiguate"]
                if 1 <= k <= len(opts):
                    idx = opts[k - 1]["index"]
                    print_recipe(_row_to_recipe(idx))
                else:
                    print("Invalid choice.")
            else:
                # treat as a new query; loop continues
                pass
        else:
            print_recipe(result)


if __name__ == "__main__":
    main()
