class PantryManager {
  constructor() {
    this.pantryItems = [];
    this.matchedRecipes = [];
    this.shoppingList = [];
    this.currentCookingRecipe = null;
    this.cookingState = null;
    this.attachEventListeners();
  }

  attachEventListeners() {
    document.addEventListener('click', (e) => {
      if (e.target?.id === 'addPantryBtn') {
        e.preventDefault();
        this.addIngredient();
      }
      if (e.target?.id === 'matchRecipesBtn') {
        e.preventDefault();
        this.findMatchingRecipes();
      }
      if (e.target?.id === 'clearPantryBtn') {
        e.preventDefault();
        this.clearAllPantry();
      }
      if (e.target?.classList.contains('pantry-item-delete')) {
        e.preventDefault();
        this.deletePantryItem(e.target.dataset.id);
      }
      if (e.target?.classList.contains('btn-add-to-shopping')) {
        e.preventDefault();
        const recipeId = e.target.dataset.recipeId;
        const ingredient = e.target.dataset.ingredient;
        this.addToShoppingList(recipeId, ingredient);
      }
      if (e.target?.classList.contains('btn-add-all-missing')) {
        e.preventDefault();
        const recipeId = e.target.dataset.recipeId;
        this.addAllMissingToShoppingList(recipeId);
      }
      if (e.target?.classList.contains('btn-view-shopping')) {
        e.preventDefault();
        this.toggleShoppingListView();
      }
      if (e.target?.classList.contains('btn-remove-shopping')) {
        e.preventDefault();
        const index = parseInt(e.target.dataset.index, 10);
        this.removeFromShoppingList(index);
      }
      if (e.target?.classList.contains('btn-add-missing-to-pantry')) {
        e.preventDefault();
        const recipeId = e.target.dataset.recipeId;
        this.addMissingIngredientsToPantry(recipeId);
      }
      if (e.target?.classList.contains('btn-close-recipe') || e.target?.classList.contains('btn-remove-recipe')) {
        e.preventDefault();
        const recipeId = e.target.dataset.recipeId;
        this.removeRecipeFromPantry(recipeId);
      }
      if (e.target?.classList.contains('btn-cook-recipe')) {
        e.preventDefault();
        const recipeId = e.target.dataset.recipeId;
        this.startCookingRecipe(recipeId);
      }
      if (e.target?.classList.contains('btn-generate-recipe')) {
        e.preventDefault();
        this.generateRecipeWithAI();
      }
      if (e.target?.classList.contains('btn-finish-cooking')) {
        e.preventDefault();
        this.finishCooking();
      }
      if (e.target?.classList.contains('btn-close-cooking')) {
        e.preventDefault();
        this.closeCookingModal();
      }
    });

    document.addEventListener('keypress', (e) => {
      if (e.key === 'Enter' && e.target?.id === 'pantryInput') {
        e.preventDefault();
        this.addIngredient();
      }
    });
  }

  async addIngredient() {
    const input = document.querySelector('#pantryInput');
    const expiry = document.querySelector('#pantryExpiry');
    const rawInput = input?.value?.trim();
    const expiryDays = parseInt(expiry?.value || '7', 10);

    if (!rawInput) {
      alert('Please enter an ingredient name');
      return;
    }

    if (!state.currentUser) {
      alert('Please login first');
      return;
    }

    try {
      const ingredients = rawInput
        .split(',')
        .map(ing => ing.trim())
        .filter(ing => ing.length > 0);

      if (ingredients.length === 0) {
        alert('Please enter valid ingredient(s)');
        return;
      }

      let successCount = 0;
      for (const name of ingredients) {
        const res = await fetch(`${API}/api/pantry?user=${encodeURIComponent(state.currentUser.email)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, expiry: expiryDays })
        });

        if (res.ok) {
          successCount++;
        }
      }

      input.value = '';
      expiry.value = '7';
      this.renderPantryItems();

      if (successCount > 0) {
        const msg = successCount === 1 ? `"${ingredients[0]}" added to pantry!` : `${successCount} ingredients added!`;
        this.showNotification(msg);
      }
    } catch (e) {
      console.error('Add ingredient error:', e);
      alert('Error adding ingredient');
    }
  }

  async findMatchingRecipes() {
    if (!state.currentUser) {
      alert('Please login first');
      return;
    }

    const pantryList = document.querySelector('#pantryList');
    if (!pantryList || pantryList.innerHTML.includes('No ingredients')) {
      alert('Please add ingredients to your pantry first');
      return;
    }

    const matchBtn = document.querySelector('#matchRecipesBtn');
    if (matchBtn) {
      matchBtn.disabled = true;
      matchBtn.textContent = 'Searching recipes...';
    }

    try {
      const ingredientElements = document.querySelectorAll('.pantry-item-name');
      const ingredients = Array.from(ingredientElements).map(el => el.textContent.trim());

      if (ingredients.length === 0) {
        alert('Please add ingredients first');
        if (matchBtn) {
          matchBtn.disabled = false;
          matchBtn.textContent = 'Find Matching Recipes';
        }
        return;
      }

      const res = await fetch(`${API}/api/pantry/match?user=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ingredients: ingredients,
          threshold: 0.7,
          top_n: 5
        })
      });

      if (!res.ok) {
        const errorData = await res.json();
        alert('Error: ' + (errorData.error || 'Failed to find recipes'));
        return;
      }

      const data = await res.json();
      let matches = data.matches || [];

      // Filter out previously removed recipes
      try {
        const removedKey = `removed-recipes-${state.currentUser?.email}`;
        const removed = JSON.parse(localStorage.getItem(removedKey) || '[]');
        matches = matches.filter(m => !removed.includes(m.name));
      } catch (e) {
        console.error('Error filtering removed recipes:', e);
      }

      // Transform server matches into UI-friendly objects
      const recipes = matches.map(m => {
        const total = m.ingredient_count || (m.missing ? m.missing.length + Math.max(1, Math.round((m.score || 0) * (m.missing.length + 1))) : 0);
        const matched = Math.round((m.score || 0) * total);
        const matchPercentage = Math.round((m.score || 0) * 100);
        return {
          id: to_recipe_id(m.name || ''),
          name: m.name || '',
          matchPercentage: matchPercentage,
          matchedIngredients: matched,
          totalIngredients: total,
          missingIngredients: m.missing || [],
          substitutions: m.substitutions || {},
          score: m.score || 0
        };
      });

      this.matchedRecipes = recipes;

      if (this.matchedRecipes.length === 0) {
        if (data && data.use_gemini) {
          this.showNotification('No confident matches — try generating with AI (Gemini)');
        } else {
          this.showNotification('No recipes found. Try adding more ingredients or generate a recipe with AI!');
        }
      } else {
        this.showNotification(`Found ${this.matchedRecipes.length} matching recipes!`);
      }

      this.renderMatchedRecipes();
      setTimeout(() => this.scrollToRecipes(), 100);
    } catch (e) {
      console.error('Recipe matching error:', e);
      alert('Error finding recipes: ' + e.message);
    } finally {
      if (matchBtn) {
        matchBtn.disabled = false;
        matchBtn.textContent = 'Find Matching Recipes';
      }
    }
  }

  async renderPantryItems() {
    const list = document.querySelector('#pantryList');
    if (!list) return;

    try {
      const res = await fetch(`${API}/api/pantry?user=${encodeURIComponent(state.currentUser.email)}`);
      const items = await res.json();
      this.pantryItems = items || [];

      if (this.pantryItems.length === 0) {
        list.innerHTML = '<div class="muted" style="padding:20px;text-align:center">No ingredients in your pantry yet</div>';
        return;
      }

      const itemsHtml = this.pantryItems.map(item => `
        <div class="pantry-item-card">
          <div class="pantry-item-content">
            <div class="pantry-item-name">${this.escapeHtml(item.name)}</div>
            <div class="pantry-item-expiry">Expires in ${item.expiry} days</div>
          </div>
          <button class="btn-small pantry-item-delete" data-id="${item._id}">Remove</button>
        </div>
      `).join('');

      list.innerHTML = itemsHtml;
    } catch (e) {
      console.error('Render pantry error:', e);
      list.innerHTML = '<div class="error">Failed to load pantry items</div>';
    }
  }

  async deletePantryItem(id) {
    if (!confirm('Remove this ingredient from your pantry?')) return;

    try {
      const res = await fetch(`${API}/api/pantry/${id}?user=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'DELETE'
      });

      if (!res.ok) {
        alert('Failed to delete item');
        return;
      }

      this.renderPantryItems();
      this.showNotification('Ingredient removed');
    } catch (e) {
      console.error('Delete error:', e);
      alert('Error deleting ingredient');
    }
  }

  async clearAllPantry() {
    if (this.pantryItems.length === 0) {
      alert('Your pantry is already empty');
      return;
    }

    if (!confirm(`Are you sure you want to remove all ${this.pantryItems.length} ingredients?`)) {
      return;
    }

    try {
      let count = 0;
      for (const item of this.pantryItems) {
        const res = await fetch(`${API}/api/pantry/${item._id}?user=${encodeURIComponent(state.currentUser.email)}`, {
          method: 'DELETE'
        });
        if (res.ok) count++;
      }

      this.renderPantryItems();
      this.showNotification(`Removed ${count} ingredients`);
    } catch (e) {
      console.error('Clear all error:', e);
      alert('Error clearing pantry');
    }
  }

  renderMatchedRecipes() {
    const container = document.querySelector('#matchedRecipesContainer');
    if (!container) return;

    if (this.matchedRecipes.length === 0) {
      container.innerHTML = `
        <div class="no-matches" style="padding:20px;text-align:center">
          <p class="muted">No recipes found matching your ingredients (50% or more).</p>
          <p class="muted" style="font-size:12px">Try adding more ingredients or generate a recipe with AI.</p>
          <button class="btn btn-generate-recipe" style="margin-top:12px">Generate with AI</button>
        </div>
      `;
      container.style.display = 'block';
      return;
    }

    // Show only the highest matching recipe
    const bestRecipe = this.matchedRecipes[0];
    const matchColor = bestRecipe.matchPercentage >= 90 ? '#10b981' : bestRecipe.matchPercentage >= 80 ? '#f59e0b' : '#ef4444';
    const missingCount = bestRecipe.missingIngredients.length;

    const missingHtml = missingCount > 0 ? `
      <div class="recipe-missing-section">
        <div class="recipe-missing-header">Missing Ingredients (${missingCount})</div>
        <div class="recipe-missing-list">
          ${bestRecipe.missingIngredients.slice(0, 3).map(ing => `
            <div class="missing-item" style="padding:6px;background:#f8fafc;border-radius:4px;margin-bottom:4px;font-size:13px">
              ${this.escapeHtml(ing.substring(0, 50))}
            </div>
          `).join('')}
          ${missingCount > 3 ? `<div class="muted" style="font-size:12px;margin-top:6px">+${missingCount - 3} more</div>` : ''}
        </div>
      </div>
    ` : '';

    const recipeHtml = `
      <div class="recipe-match-card" style="padding:16px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px">
          <div>
            <div class="recipe-match-title" style="font-size:16px;font-weight:600;margin-bottom:4px">${this.escapeHtml(bestRecipe.name)}</div>
            <div style="font-size:13px;color:#666">
              ${bestRecipe.matchedIngredients} of ${bestRecipe.totalIngredients} ingredients available
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <div style="background-color:${matchColor};color:#fff;padding:6px 12px;border-radius:6px;font-weight:600;font-size:13px">
              ${bestRecipe.matchPercentage}% Match
            </div>
            <button class="btn-remove-recipe" data-recipe-id="${bestRecipe.id}" style="background:none;border:none;font-size:20px;cursor:pointer;padding:0;color:#ef4444;font-weight:600;width:24px;height:24px;display:flex;align-items:center;justify-content:center" title="Remove recipe">×</button>
          </div>
        </div>
        ${missingHtml}
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn btn-cook-recipe" data-recipe-id="${bestRecipe.id}" style="flex:1;background:#3b82f6;color:#fff;padding:10px;border:none;border-radius:6px;cursor:pointer;font-weight:600">Start Cooking</button>
          <button class="btn-add-all-missing btn alt" data-recipe-id="${bestRecipe.id}" style="flex:1;padding:10px;border-radius:6px;cursor:pointer;font-weight:600">Shopping List</button>
        </div>
      </div>
    `;

    container.innerHTML = `
      <div style="margin-bottom:16px">
        <h4 style="margin:0 0 8px">Best Matching Recipe</h4>
        <p class="muted" style="margin:0;font-size:13px">Recipe with highest match to your ingredients</p>
      </div>
      <div>${recipeHtml}</div>
      <div style="margin-top:16px;text-align:center">
        <button class="btn-generate-recipe" style="padding:10px 20px;background:#8b5cf6;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600">Don't like this? Generate with AI</button>
      </div>
    `;
    container.style.display = 'block';
  }

  async startCookingRecipe(recipeId) {
    try {
      const recipe = this.matchedRecipes.find(r => r.id === recipeId);
      if (!recipe) {
        alert('Recipe not found');
        return;
      }

      // Use data from matched recipe (which now includes steps and ingredients)
      let recipeData = {
        name: recipe.name,
        id: recipe.id,
        ingredients: recipe.ingredients || [],
        steps: recipe.steps || [],
        allIngredients: recipe.allIngredients || []
      };

      // If we don't have steps, try to fetch from API
      if (!recipeData.steps || recipeData.steps.length === 0) {
        try {
          const recipeName = recipe.name;
          const nameSlug = recipeName.toLowerCase().replace(/\s+/g, '-');
          const res = await fetch(`${API}/api/recipes/${nameSlug}`);

          if (res.ok) {
            const apiData = await res.json();
            recipeData.steps = apiData.steps || recipeData.steps;
            recipeData.ingredients = apiData.ingredients || recipeData.ingredients;
          }
        } catch (e) {
          console.error('Failed to fetch additional recipe details:', e);
          // Continue with what we have
        }
      }

      this.currentCookingRecipe = recipeData;

      this.cookingState = {
        stepIndex: 0,
        totalSteps: (recipeData.steps || []).length,
        servings: 2,
        missingIngredients: recipe.missingIngredients || [],
        substitutions: {},
        ingredientsFinal: JSON.parse(JSON.stringify(recipeData.ingredients))
      };

      if (this.cookingState.totalSteps === 0) {
        alert('No cooking steps found for this recipe');
        return;
      }

      this.showSubstitutionModal();
    } catch (e) {
      console.error('Start cooking error:', e);
      alert('Error starting cooking mode: ' + e.message);
    }
  }

  showSubstitutionModal() {
    if (!this.currentCookingRecipe || !this.cookingState) return;

    const recipe = this.currentCookingRecipe;
    const missingIngs = this.cookingState.missingIngredients || [];

    if (missingIngs.length === 0) {
      this.startVoiceCooking();
      return;
    }

    const modal = document.createElement('div');
    modal.id = 'substitutionModal';
    modal.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      padding: 20px;
    `;

    const substitutionsList = missingIngs.map((ing, idx) => `
      <div style="padding:16px;background:#fef3c7;border-radius:8px;margin-bottom:12px;border-left:4px solid #f59e0b">
        <div style="font-weight:600;margin-bottom:12px;color:#92400e">⚠️ Missing: ${this.escapeHtml(ing)}</div>
        <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
          <button class="btn-substitute" data-ingredient="${this.escapeHtml(ing)}" data-action="skip" style="padding:8px 12px;background:#fff;border:2px solid #f59e0b;border-radius:6px;cursor:pointer;font-weight:500;font-size:13px">Skip (Shop)</button>
          <button class="btn-substitute" data-ingredient="${this.escapeHtml(ing)}" data-action="use-similar" style="padding:8px 12px;background:#fff;border:2px solid #d97706;border-radius:6px;cursor:pointer;font-weight:500;font-size:13px">Use Similar</button>
        </div>
        <div style="font-size:12px;color:#92400e;background:#fff;padding:8px;border-radius:4px">
          💡 Common substitutes: Use any available oil, spice mix, or similar vegetable
        </div>
      </div>
    `).join('');

    modal.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:600px;width:100%;max-height:85vh;overflow-y:auto;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,0.3)">
        <h2 style="margin:0 0 20px;font-size:20px">Handle Missing Ingredients</h2>
        <p style="color:#666;margin-bottom:20px">You're missing some ingredients. Choose to shop for them or use available substitutes.</p>

        ${substitutionsList}

        <button id="startCookingBtn" style="width:100%;padding:12px;background:#3b82f6;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:14px;margin-top:16px">Start Cooking</button>
      </div>
    `;

    const existing = document.getElementById('substitutionModal');
    if (existing) existing.remove();

    document.body.appendChild(modal);

    document.querySelectorAll('.btn-substitute').forEach(btn => {
      btn.addEventListener('click', () => {
        const ingredient = btn.dataset.ingredient;
        const action = btn.dataset.action;

        if (action === 'skip') {
          this.addToShoppingList(null, ingredient);
          btn.style.background = '#dcfce7';
          btn.style.borderColor = '#16a34a';
          btn.textContent = '✓ Added to List';
          btn.disabled = true;
        } else if (action === 'use-similar') {
          this.cookingState.substitutions[ingredient] = true;
          btn.style.background = '#dbeafe';
          btn.style.borderColor = '#0284c7';
          btn.textContent = '✓ Will Substitute';
          btn.disabled = true;
        }
      });
    });

    document.getElementById('startCookingBtn').addEventListener('click', () => {
      const m = document.getElementById('substitutionModal');
      if (m) m.remove();
      this.startVoiceCooking();
    });
  }

  startVoiceCooking() {
    if (!this.currentCookingRecipe || !this.cookingState) return;

    // Show cooking modal
    this.showCookingModalWithVoice();

    // Start voice interaction after a short delay
    setTimeout(() => {
      this.readCurrentStep();
    }, 500);
  }

  showCookingModalWithVoice() {
    if (!this.currentCookingRecipe) return;

    const modal = document.createElement('div');
    modal.id = 'cookingModalVoice';
    modal.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      padding: 20px;
    `;

    const recipe = this.currentCookingRecipe;
    const steps = recipe.steps || [];
    const stepIndex = this.cookingState.stepIndex;
    const currentStep = steps[stepIndex] || 'No steps found';

    // Build ingredients list with substitutions applied
    let ingredients = this.cookingState.ingredientsFinal || recipe.ingredients || [];
    const ingredientsList = ingredients.map(ing => {
      let display = `${ing.qty ? `${ing.qty} ${ing.unit}` : ''} ${ing.name}`.trim();

      // Check if this ingredient was substituted
      const wasSubstituted = this.cookingState.substitutions[ing.name];
      if (wasSubstituted) {
        display += ' (or similar)';
      }

      return `
        <div style="padding:8px;background:#f8fafc;border-radius:4px;font-size:13px;margin-bottom:4px;border-left:3px solid ${wasSubstituted ? '#3b82f6' : '#e5e7eb'}">
          ${display}
        </div>
      `;
    }).join('');

    const missingIngs = this.cookingState.missingIngredients || [];
    const missingWarning = missingIngs.length > 0 ? `
      <div style="background:#fef3c7;padding:12px;border-radius:8px;margin-bottom:20px;border-left:4px solid #f59e0b;font-size:13px">
        <div style="font-weight:600;color:#92400e;margin-bottom:6px">⚠️ Missing Ingredients</div>
        ${missingIngs.slice(0, 3).map(ing => `<div>• ${this.escapeHtml(ing)}</div>`).join('')}
        ${missingIngs.length > 3 ? `<div>+${missingIngs.length - 3} more</div>` : ''}
      </div>
    ` : '';

    modal.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:600px;width:100%;max-height:85vh;overflow-y:auto;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,0.3)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
          <h2 style="margin:0;font-size:20px">${this.escapeHtml(recipe.name)}</h2>
          <button class="btn-close-cooking" style="background:none;border:none;font-size:28px;cursor:pointer;color:#999;padding:0">×</button>
        </div>

        <div style="background:#f0f9ff;padding:12px;border-radius:8px;margin-bottom:20px;border-left:4px solid #3b82f6">
          <div style="font-size:13px;font-weight:600;color:#1e40af;margin-bottom:8px">📋 Ingredients</div>
          ${ingredientsList}
        </div>

        ${missingWarning}

        <div style="background:#f5f3ff;padding:16px;border-radius:8px;margin-bottom:20px;border-left:4px solid #8b5cf6">
          <div style="font-size:12px;color:#666;margin-bottom:8px">Step ${stepIndex + 1} of ${steps.length}</div>
          <div id="currentStepText" style="font-size:16px;line-height:1.5;color:#1f2937;margin-bottom:12px">${currentStep}</div>
          <div id="voiceStatus" style="padding:10px;background:#fff9e6;border-radius:6px;border-left:3px solid #8b5cf6;font-size:13px;color:#6b21a8;font-weight:600;display:block;animation:pulse 1s infinite">
            ⏳ Waiting for you to say "done"...
          </div>
        </div>

        <div style="display:flex;gap:8px;justify-content:center;margin-bottom:16px;flex-wrap:wrap">
          <button id="repeatStepBtn" style="padding:10px 16px;background:#e5e7eb;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:13px;transition:all 0.2s">🔄 Repeat</button>
          <button id="stepDoneBtn" style="padding:10px 16px;background:#10b981;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:13px;transition:all 0.2s;box-shadow:0 2px 8px rgba(16,185,129,0.3)">✓ Done with Step</button>
        </div>

        <button class="btn-finish-cooking" style="width:100%;padding:12px;background:#ef4444;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:14px">Finish Cooking</button>
      </div>
    `;

    // Add CSS animation for the pulse effect
    if (!document.querySelector('style[data-cooking-animation]')) {
      const style = document.createElement('style');
      style.setAttribute('data-cooking-animation', 'true');
      style.textContent = `
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.7; }
        }
        #stepDoneBtn:hover {
          background:#059669;
          box-shadow:0 4px 12px rgba(16,185,129,0.5);
        }
        #repeatStepBtn:hover {
          background:#d1d5db;
        }
      `;
      document.head.appendChild(style);
    }

    const existing = document.getElementById('cookingModalVoice');
    if (existing) existing.remove();

    document.body.appendChild(modal);

    document.getElementById('repeatStepBtn').addEventListener('click', () => {
      const statusDiv = document.getElementById('voiceStatus');
      if (statusDiv) {
        statusDiv.textContent = '🔄 Repeating step...';
      }
      this.readCurrentStep();
    });

    document.getElementById('stepDoneBtn').addEventListener('click', () => {
      const statusDiv = document.getElementById('voiceStatus');
      if (statusDiv) {
        statusDiv.textContent = '✓ Great! Moving to next step...';
      }
      // Disable button to prevent multiple clicks
      const btn = document.getElementById('stepDoneBtn');
      if (btn) {
        btn.disabled = true;
        btn.style.opacity = '0.6';
      }
      setTimeout(() => this.moveToNextStep(), 300);
    });
  }

  readCurrentStep() {
    if (!this.currentCookingRecipe || !this.cookingState) return;

    const steps = this.currentCookingRecipe.steps || [];
    const stepIndex = this.cookingState.stepIndex;
    const currentStep = steps[stepIndex];

    if (!currentStep) return;

    // Update status to show we're speaking
    const statusDiv = document.getElementById('voiceStatus');
    if (statusDiv) {
      statusDiv.style.display = 'block';
      statusDiv.textContent = '🔊 Reading step...';
    }

    // Use browser TTS if available, otherwise just display
    this.speakText(currentStep);
  }

  speakText(text) {
    if (!('speechSynthesis' in window)) {
      console.log('Speech synthesis not available');
      this.promptForConfirmation();
      return;
    }

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.9;
    utterance.pitch = 1;

    utterance.onend = () => {
      // After step is read, add a prompt message then listen for confirmation
      this.speakPrompt();
    };

    utterance.onerror = () => {
      // If TTS fails, still prompt for confirmation
      this.promptForConfirmation();
    };

    window.speechSynthesis.speak(utterance);
  }

  speakPrompt() {
    // Read the confirmation prompt
    if (!('speechSynthesis' in window)) {
      this.promptForConfirmation();
      return;
    }

    const prompt = "When you have finished this step, please say 'done' or click the 'Done with Step' button.";
    const utterance = new SpeechSynthesisUtterance(prompt);
    utterance.rate = 1.0;
    utterance.pitch = 1;

    utterance.onend = () => {
      this.listenForStepConfirmation();
    };

    utterance.onerror = () => {
      this.listenForStepConfirmation();
    };

    window.speechSynthesis.speak(utterance);
  }

  promptForConfirmation() {
    const statusDiv = document.getElementById('voiceStatus');
    if (statusDiv) {
      statusDiv.style.display = 'block';
      statusDiv.textContent = '🎤 Waiting for you to say "done"...';
    }
    this.listenForStepConfirmation();
  }

  listenForStepConfirmation() {
    if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
      console.log('Speech recognition not available');
      const statusDiv = document.getElementById('voiceStatus');
      if (statusDiv) {
        statusDiv.style.display = 'block';
        statusDiv.textContent = '🎤 Please click "Done with Step" button to continue.';
      }
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.continuous = false;
    recognition.interimResults = false;

    const statusDiv = document.getElementById('voiceStatus');
    if (statusDiv) {
      statusDiv.style.display = 'block';
      statusDiv.textContent = '🎤 Listening for "done"...';
    }

    let heardSomething = false;

    recognition.onstart = () => {
      if (statusDiv) {
        statusDiv.textContent = '🎤 Listening...';
      }
    };

    recognition.onresult = (event) => {
      heardSomething = true;
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }

      const spoken = transcript.toLowerCase().trim();
      if (statusDiv) {
        statusDiv.textContent = `📝 You said: "${transcript}"`;
      }

      if (spoken.includes('done') || spoken.includes('yes') || spoken.includes('next') || spoken.includes('completed')) {
        if (statusDiv) {
          statusDiv.textContent = '✓ Moving to next step...';
        }
        setTimeout(() => this.moveToNextStep(), 500);
      } else if (spoken.includes('repeat') || spoken.includes('again')) {
        if (statusDiv) {
          statusDiv.textContent = '🔄 Repeating step...';
        }
        setTimeout(() => this.readCurrentStep(), 500);
      } else {
        // User said something but it wasn't recognized as a command
        if (statusDiv) {
          statusDiv.textContent = `❓ Didn't understand. Please say "done" to continue.`;
        }
        // Restart listening after a short delay
        setTimeout(() => this.listenForStepConfirmation(), 1500);
      }
    };

    recognition.onerror = (event) => {
      if (statusDiv) {
        if (heardSomething) {
          statusDiv.textContent = `❌ Recognition error. Click "Done with Step" or say "done" again.`;
        } else {
          statusDiv.textContent = `🎤 No speech detected. Click "Done with Step" or say "done".`;
        }
      }
      // Don't auto-restart on error, let user try the button
    };

    recognition.onend = () => {
      if (statusDiv && statusDiv.textContent === '🎤 Listening...') {
        // Only update if nothing else happened (not already in a "moving" or "repeating" state)
        statusDiv.textContent = `❓ Didn't catch that. Click "Done with Step" or say "done".`;
      }
    };

    try {
      recognition.start();
    } catch (e) {
      console.log('Speech recognition error:', e);
      if (statusDiv) {
        statusDiv.textContent = '🎤 Please click "Done with Step" to continue.';
      }
    }
  }

  moveToNextStep() {
    if (!this.cookingState) return;

    if (this.cookingState.stepIndex < this.cookingState.totalSteps - 1) {
      this.cookingState.stepIndex++;

      // Hide current modal
      const currentModal = document.getElementById('cookingModalVoice');
      if (currentModal) {
        currentModal.style.opacity = '0';
        currentModal.style.transition = 'opacity 0.3s';
      }

      // Show new modal after transition
      setTimeout(() => {
        if (currentModal) currentModal.remove();
        this.showCookingModalWithVoice();

        // Read step after modal is shown
        setTimeout(() => {
          this.readCurrentStep();
        }, 300);
      }, 300);
    } else {
      // All steps complete
      const modal = document.getElementById('cookingModalVoice');
      if (modal) {
        modal.style.opacity = '0';
        modal.style.transition = 'opacity 0.3s';
        setTimeout(() => {
          if (modal.parentNode) modal.remove();
          this.finishCooking();
        }, 300);
      } else {
        this.finishCooking();
      }
    }
  }


  closeCookingModal() {
    const modal = document.getElementById('cookingModalVoice');
    if (modal) modal.remove();

    const substitutionModal = document.getElementById('substitutionModal');
    if (substitutionModal) substitutionModal.remove();

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  stopAllVoice() {
    try {
      // Cancel speech synthesis
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.pause();
      }
    } catch (e) {
      console.error('Error cancelling speech synthesis:', e);
    }

    try {
      // Stop speech recognition
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        try {
          recognition.abort();
          recognition.stop();
        } catch (e) {}
      }
    } catch (e) {
      console.error('Error stopping speech recognition:', e);
    }

    try {
      // Stop and remove any audio elements
      const audioElements = document.querySelectorAll('audio');
      audioElements.forEach(audio => {
        try {
          audio.pause();
          audio.currentTime = 0;
          audio.src = '';
        } catch (e) {}
      });
    } catch (e) {
      console.error('Error stopping audio elements:', e);
    }

    try {
      // Revoke object URLs to free memory
      const audioElements = document.querySelectorAll('audio[src^="blob:"]');
      audioElements.forEach(audio => {
        try {
          const src = audio.src;
          if (src && src.startsWith('blob:')) {
            URL.revokeObjectURL(src);
          }
        } catch (e) {}
      });
    } catch (e) {
      console.error('Error revoking audio URLs:', e);
    }
  }

  finishCooking() {
    const modal = document.getElementById('cookingModalVoice');
    if (modal) modal.remove();

    this.showFeedbackModal();
  }

  showFeedbackModal() {
    if (!this.currentCookingRecipe) return;

    const recipeName = this.currentCookingRecipe.name;
    const modal = document.createElement('div');
    modal.id = 'feedbackModal';
    modal.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      padding: 20px;
    `;

    modal.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:500px;width:100%;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,0.3)">
        <h2 style="margin:0 0 16px;font-size:20px">How was your dish?</h2>
        
        <div style="margin-bottom:24px">
          <div style="font-weight:600;margin-bottom:12px">Salt Level</div>
          <div style="display:flex;gap:8px">
            <button class="feedback-salt-btn" data-value="-1" style="flex:1;padding:12px;border:2px solid #e5e7eb;border-radius:6px;background:#fff;cursor:pointer;font-size:14px;font-weight:600">Too Salty</button>
            <button class="feedback-salt-btn" data-value="0" style="flex:1;padding:12px;border:2px solid #3b82f6;border-radius:6px;background:#eff6ff;cursor:pointer;font-size:14px;font-weight:600">Perfect</button>
            <button class="feedback-salt-btn" data-value="1" style="flex:1;padding:12px;border:2px solid #e5e7eb;border-radius:6px;background:#fff;cursor:pointer;font-size:14px;font-weight:600">Too Bland</button>
          </div>
        </div>

        <div style="margin-bottom:24px">
          <div style="font-weight:600;margin-bottom:12px">Spice Level</div>
          <div style="display:flex;gap:8px">
            <button class="feedback-spice-btn" data-value="-1" style="flex:1;padding:12px;border:2px solid #e5e7eb;border-radius:6px;background:#fff;cursor:pointer;font-size:14px;font-weight:600">Too Spicy</button>
            <button class="feedback-spice-btn" data-value="0" style="flex:1;padding:12px;border:2px solid #3b82f6;border-radius:6px;background:#eff6ff;cursor:pointer;font-size:14px;font-weight:600">Perfect</button>
            <button class="feedback-spice-btn" data-value="1" style="flex:1;padding:12px;border:2px solid #e5e7eb;border-radius:6px;background:#fff;cursor:pointer;font-size:14px;font-weight:600">Not Spicy Enough</button>
          </div>
        </div>

        <div style="margin-bottom:24px">
          <label style="font-weight:600;margin-bottom:8px;display:block">Notes (optional)</label>
          <textarea id="feedbackNotes" style="width:100%;padding:10px;border:1px solid #e5e7eb;border-radius:6px;font-size:13px;font-family:inherit" rows="3" placeholder="Any other comments..."></textarea>
        </div>

        <button id="submitFeedbackBtn" style="width:100%;padding:12px;background:#10b981;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:14px">Submit & Finish</button>
      </div>
    `;

    const existing = document.getElementById('feedbackModal');
    if (existing) existing.remove();

    document.body.appendChild(modal);

    let salt = 0, spice = 0;
    document.querySelectorAll('.feedback-salt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        salt = parseInt(btn.dataset.value);
        document.querySelectorAll('.feedback-salt-btn').forEach(b => {
          b.style.borderColor = b === btn ? '#3b82f6' : '#e5e7eb';
          b.style.background = b === btn ? '#eff6ff' : '#fff';
        });
      });
    });

    document.querySelectorAll('.feedback-spice-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        spice = parseInt(btn.dataset.value);
        document.querySelectorAll('.feedback-spice-btn').forEach(b => {
          b.style.borderColor = b === btn ? '#3b82f6' : '#e5e7eb';
          b.style.background = b === btn ? '#eff6ff' : '#fff';
        });
      });
    });

    document.getElementById('submitFeedbackBtn').addEventListener('click', async () => {
      const notes = document.getElementById('feedbackNotes').value;
      
      try {
        const recipeName = this.currentCookingRecipe.name;
        const recipeId = to_recipe_id(recipeName);
        
        const res = await fetch(`${API}/api/cooking-feedback/${recipeId}?user=${encodeURIComponent(state.currentUser.email)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            salt,
            spice,
            notes,
            servings: this.cookingState.servings
          })
        });

        if (res.ok) {
          const feedbackModal = document.getElementById('feedbackModal');
          if (feedbackModal) feedbackModal.remove();
          this.showNotification('Thanks for the feedback! 🎉');
        } else {
          alert('Failed to submit feedback');
        }
      } catch (e) {
        console.error('Feedback error:', e);
        alert('Error submitting feedback');
      }
    });
  }

  async generateRecipeWithAI() {
    if (!state.currentUser) {
      alert('Please login first');
      return;
    }

    const pantryList = document.querySelector('#pantryList');
    if (!pantryList || pantryList.innerHTML.includes('No ingredients')) {
      alert('Please add ingredients to your pantry first');
      return;
    }

    const generateBtn = document.querySelector('.btn-generate-recipe');
    if (generateBtn) {
      generateBtn.disabled = true;
      generateBtn.textContent = 'Generating with AI...';
    }

    try {
      const ingredientElements = document.querySelectorAll('.pantry-item-name');
      const ingredients = Array.from(ingredientElements).map(el => el.textContent.trim());

      const res = await fetch(`${API}/api/pantry/generate-recipe?user=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pantryItems: ingredients })
      });

      if (!res.ok) {
        const errorData = await res.json();
        alert('Error: ' + (errorData.error || 'Failed to generate recipe'));
        return;
      }

      const data = await res.json();
      if (data.success && data.recipe) {
        this.currentCookingRecipe = data.recipe;
        this.cookingState = {
          stepIndex: 0,
          totalSteps: (data.recipe.steps || []).length,
          servings: 2,
          missingIngredients: []
        };

        this.showAIRecipeModal(data.recipe);
      } else {
        alert('Failed to generate recipe');
      }
    } catch (e) {
      console.error('AI generation error:', e);
      alert('Error generating recipe: ' + e.message);
    } finally {
      const btns = document.querySelectorAll('.btn-generate-recipe');
      btns.forEach(btn => {
        btn.disabled = false;
        btn.textContent = 'Generate More with AI';
      });
    }
  }

  startAICooking() {
    // Initialize cooking state for AI recipe
    if (!this.currentCookingRecipe) {
      alert('Recipe not found');
      return;
    }

    const recipe = this.currentCookingRecipe;
    this.cookingState = {
      stepIndex: 0,
      totalSteps: (recipe.steps || []).length,
      servings: 2,
      missingIngredients: [],
      substitutions: {},
      ingredientsFinal: JSON.parse(JSON.stringify(recipe.ingredients || []))
    };

    if (this.cookingState.totalSteps === 0) {
      alert('No cooking steps found for this recipe');
      return;
    }

    // Start voice cooking immediately (no missing ingredients for AI recipes)
    this.startVoiceCooking();
  }

  showAIRecipeModal(recipe) {
    const modal = document.createElement('div');
    modal.id = 'aiRecipeModal';
    modal.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      padding: 20px;
    `;

    const ingredients = recipe.ingredients || [];
    const ingredientsList = ingredients.map(ing => `
      <div style="padding:8px;background:#f8fafc;border-radius:4px;font-size:13px;margin-bottom:4px">
        ${ing.qty ? `${ing.qty} ${ing.unit}` : ''} ${ing.name}
      </div>
    `).join('');

    const alternatives = (recipe.alternatives || []).map(alt => `
      <div style="padding:8px;background:#fef3c7;border-radius:4px;font-size:13px;color:#92400e;margin-bottom:4px">
        💡 ${alt}
      </div>
    `).join('');

    modal.innerHTML = `
      <div style="background:#fff;border-radius:16px;max-width:600px;width:100%;max-height:85vh;overflow-y:auto;padding:24px;box-shadow:0 10px 40px rgba(0,0,0,0.3)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px">
          <div>
            <div style="font-size:12px;color:#8b5cf6;font-weight:600;margin-bottom:4px">✨ AI Generated</div>
            <h2 style="margin:0;font-size:20px">${this.escapeHtml(recipe.name)}</h2>
          </div>
          <button id="closeAIModal" style="background:none;border:none;font-size:28px;cursor:pointer;color:#999;padding:0">×</button>
        </div>

        <div style="background:#f0f9ff;padding:12px;border-radius:8px;margin-bottom:20px;border-left:4px solid #3b82f6">
          <div style="font-size:13px;font-weight:600;color:#1e40af;margin-bottom:8px">📋 Ingredients</div>
          ${ingredientsList}
        </div>

        ${alternatives ? `
          <div style="background:#fef3c7;padding:12px;border-radius:8px;margin-bottom:20px;border-left:4px solid #f59e0b">
            <div style="font-size:13px;font-weight:600;color:#92400e;margin-bottom:8px">Substitutions Available</div>
            ${alternatives}
          </div>
        ` : ''}

        <div style="background:#f5f3ff;padding:16px;border-radius:8px;margin-bottom:20px;border-left:4px solid #8b5cf6">
          <div style="font-size:12px;color:#666;margin-bottom:8px">Quick Overview</div>
          <div style="font-size:14px;line-height:1.6;color:#1f2937">
            ${(recipe.steps || []).slice(0, 3).map((s, i) => `<div style="margin-bottom:8px"><strong>Step ${i+1}:</strong> ${s.substring(0, 100)}${s.length > 100 ? '...' : ''}</div>`).join('')}
          </div>
        </div>

        <div style="display:flex;gap:8px">
          <button id="startAICooking" style="flex:1;padding:12px;background:#3b82f6;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:14px">Start Cooking</button>
          <button id="closeAIRecipe" style="flex:1;padding:12px;background:#e5e7eb;border:none;border-radius:6px;cursor:pointer;font-weight:600;font-size:14px">Generate Another</button>
        </div>
      </div>
    `;

    const existing = document.getElementById('aiRecipeModal');
    if (existing) existing.remove();

    document.body.appendChild(modal);

    document.getElementById('closeAIModal').addEventListener('click', () => {
      const m = document.getElementById('aiRecipeModal');
      if (m) m.remove();
    });

    document.getElementById('closeAIRecipe').addEventListener('click', () => {
      const m = document.getElementById('aiRecipeModal');
      if (m) m.remove();
      this.generateRecipeWithAI();
    });

    document.getElementById('startAICooking').addEventListener('click', () => {
      const m = document.getElementById('aiRecipeModal');
      if (m) m.remove();
      this.startAICooking();
    });
  }

  scrollToRecipes() {
    const container = document.querySelector('#matchedRecipesContainer');
    if (container && container.style.display !== 'none') {
      container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  removeRecipeFromPantry(recipeId) {
    const recipe = this.matchedRecipes.find(r => r.id === recipeId);
    if (!recipe) return;

    this.matchedRecipes = this.matchedRecipes.filter(r => r.id !== recipeId);

    // Save removed recipes to localStorage so they don't show again
    const removedKey = `removed-recipes-${state.currentUser?.email}`;
    try {
      const removed = JSON.parse(localStorage.getItem(removedKey) || '[]');
      if (!removed.includes(recipe.name)) {
        removed.push(recipe.name);
        localStorage.setItem(removedKey, JSON.stringify(removed));
      }
    } catch (e) {
      console.error('Error saving removed recipe:', e);
    }

    if (this.matchedRecipes.length === 0) {
      const container = document.querySelector('#matchedRecipesContainer');
      if (container) {
        container.innerHTML = `
          <div class="no-matches" style="padding:20px;text-align:center">
            <p class="muted">No recipes found matching your ingredients (50% or more).</p>
            <p class="muted" style="font-size:12px">Try adding more ingredients or generate a recipe with AI.</p>
            <button class="btn btn-generate-recipe" style="margin-top:12px">Generate with AI</button>
          </div>
        `;
        container.style.display = 'block';
      }
    } else {
      this.renderMatchedRecipes();
    }

    this.showNotification(`"${recipe.name}" removed from pantry`);
  }

  clearMatchedRecipe(recipeId) {
    // Legacy method - now calls removeRecipeFromPantry
    this.removeRecipeFromPantry(recipeId);
  }

  addToShoppingList(recipeId, ingredient) {
    const normalizedIngredient = ingredient.trim();
    const existingItem = this.shoppingList.find(
      item => item.ingredient.toLowerCase() === normalizedIngredient.toLowerCase()
    );

    if (existingItem) {
      alert(`"${normalizedIngredient}" is already in your shopping list`);
      return;
    }

    this.shoppingList.push({
      ingredient: normalizedIngredient,
      recipeId: recipeId,
      addedAt: new Date().toISOString(),
      checked: false
    });

    this.saveShoppingListToStorage();
    this.showNotification(`"${normalizedIngredient}" added to shopping list!`);
    this.renderShoppingList();
  }

  addAllMissingToShoppingList(recipeId) {
    const recipe = this.matchedRecipes.find(r => r.id === recipeId);
    if (!recipe || !recipe.missingIngredients.length) return;

    let addedCount = 0;
    for (const ing of recipe.missingIngredients) {
      const normalizedIngredient = ing.trim();
      const exists = this.shoppingList.some(
        item => item.ingredient.toLowerCase() === normalizedIngredient.toLowerCase()
      );

      if (!exists) {
        this.shoppingList.push({
          ingredient: normalizedIngredient,
          recipeId: recipeId,
          addedAt: new Date().toISOString(),
          checked: false
        });
        addedCount++;
      }
    }

    if (addedCount === 0) {
      alert('All missing ingredients are already in your shopping list');
      return;
    }

    this.saveShoppingListToStorage();
    this.showNotification(`Added ${addedCount} items to shopping list!`);
    this.renderShoppingList();
  }

  removeFromShoppingList(index) {
    this.shoppingList.splice(index, 1);
    this.saveShoppingListToStorage();
    this.renderShoppingList();
  }

  async addMissingIngredientsToPantry(recipeId) {
    const recipe = this.matchedRecipes.find(r => r.id === recipeId);
    if (!recipe || !recipe.missingIngredients.length) {
      alert('No missing ingredients to add');
      return;
    }

    if (!state.currentUser) {
      alert('Please login first');
      return;
    }

    try {
      let successCount = 0;

      for (const ing of recipe.missingIngredients) {
        const res = await fetch(`${API}/api/pantry?user=${encodeURIComponent(state.currentUser.email)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: ing.trim(), expiry: 7 })
        });

        if (res.ok) {
          successCount++;
        }
      }

      if (successCount > 0) {
        this.renderPantryItems();
        const msg = successCount === 1 ? `Added missing ingredient to pantry!` : `Added ${successCount} missing ingredients to pantry!`;
        this.showNotification(msg);
      }
    } catch (e) {
      console.error('Add missing to pantry error:', e);
      alert('Error adding ingredients to pantry');
    }
  }

  toggleShoppingListView() {
    const view = document.querySelector('#shoppingListView');
    if (view) {
      view.style.display = view.style.display === 'none' ? 'block' : 'none';
    }
  }

  renderShoppingList() {
    const container = document.querySelector('#shoppingListContainer');
    if (!container) return;

    if (this.shoppingList.length === 0) {
      container.innerHTML = '<div class="muted" style="padding:12px">No items in shopping list yet</div>';
      return;
    }

    const listHtml = this.shoppingList.map((item, idx) => `
      <div class="shopping-item" style="padding:10px;background:#f8fafc;border-radius:6px;display:flex;gap:8px;align-items:center;margin-bottom:6px">
        <input type="checkbox" class="shopping-item-check" data-index="${idx}" ${item.checked ? 'checked' : ''} />
        <span class="shopping-item-text" style="flex:1">${this.escapeHtml(item.ingredient)}</span>
        <button class="btn-remove-shopping btn-small" data-index="${idx}" style="background:#fee2e2;color:#b91c1c;border:none;padding:4px 8px;border-radius:4px;cursor:pointer;font-size:12px">Remove</button>
      </div>
    `).join('');

    container.innerHTML = listHtml;

    document.querySelectorAll('.shopping-item-check').forEach(checkbox => {
      checkbox.addEventListener('change', (e) => {
        const index = parseInt(e.target.dataset.index, 10);
        if (this.shoppingList[index]) {
          this.shoppingList[index].checked = e.target.checked;
          this.saveShoppingListToStorage();
        }
      });
    });
  }

  saveShoppingListToStorage() {
    try {
      if (state.currentUser) {
        localStorage.setItem(`shopping-list-${state.currentUser.email}`, JSON.stringify(this.shoppingList));
      }
    } catch (e) {
      console.error('Error saving shopping list:', e);
    }
  }

  loadShoppingListFromStorage() {
    try {
      if (state.currentUser) {
        const saved = localStorage.getItem(`shopping-list-${state.currentUser.email}`);
        this.shoppingList = saved ? JSON.parse(saved) : [];
        this.renderShoppingList();
      }
    } catch (e) {
      console.error('Error loading shopping list:', e);
      this.shoppingList = [];
    }
  }

  showNotification(message) {
    const notification = document.createElement('div');
    notification.className = 'pantry-notification';
    notification.textContent = message;
    notification.style.cssText = `
      position: fixed;
      bottom: 20px;
      right: 20px;
      background: #10b981;
      color: white;
      padding: 12px 20px;
      border-radius: 8px;
      font-weight: 600;
      z-index: 9999;
      animation: slideIn 0.3s ease-out;
    `;

    document.body.appendChild(notification);

    setTimeout(() => {
      notification.style.animation = 'slideOut 0.3s ease-out';
      setTimeout(() => notification.remove(), 300);
    }, 2000);
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  initialize() {
    if (state.currentUser) {
      this.renderPantryItems();
      this.loadShoppingListFromStorage();
    }
  }
}

const pantryManager = new PantryManager();
window.pantryManager = pantryManager;

// Stop all voice/audio on page unload or refresh
window.addEventListener('beforeunload', () => {
  if (window.pantryManager) {
    try {
      window.pantryManager.stopAllVoice();
    } catch (e) {
      console.error('Error stopping voice on unload:', e);
    }
  }
  // Cancel any speech synthesis
  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch (e) {}
  // Stop any audio elements
  try {
    const audioElements = document.querySelectorAll('audio');
    audioElements.forEach(audio => {
      audio.pause();
      audio.src = '';
    });
  } catch (e) {}
});

// Also cleanup on page visibility change
document.addEventListener('visibilitychange', () => {
  if (document.hidden && window.pantryManager) {
    try {
      window.pantryManager.stopAllVoice();
    } catch (e) {
      console.error('Error stopping voice on hidden:', e);
    }
  }
});

window.addEventListener('DOMContentLoaded', () => {
  console.log('Pantry manager initialized');
});
