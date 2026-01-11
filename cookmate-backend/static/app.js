const API = location.origin;

const state = {
  currentView: 'home',
  currentUser: null,
  currentUserName: null,
  recipes: [],
  allRecipes: [],
  selectedRecipe: null,
  adminDishes: [],
  adminSearchOptions: [],
  voiceMode: { active: false, ctx: null, mediaRecorder: null },
  recipeSubstitutions: {},
  appliedSubstitutions: {},
  scaledIngredients: [],
  waitingForStepsReadout: false,
  ingredientsManuallyEdited: false
};

const ADMIN_EMAIL = 'admin@gmail.com';

// Cleanup function to stop all voice activities
function stopAllVoiceActivities() {
  try {
    // Stop speech synthesis
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.pause();
    }
  } catch (e) {
    console.error('Error stopping speech synthesis:', e);
  }

  try {
    // Stop speech recognition if active
    if (state.voiceMode.active) {
      state.voiceMode.active = false;
      try { stopCommandRecognition(); } catch (e) {}
    }
  } catch (e) {
    console.error('Error stopping speech recognition:', e);
  }

  try {
    // Stop any audio playback
    if (state.voiceMode.currentAudio) {
      try {
        state.voiceMode.currentAudio.pause();
        state.voiceMode.currentAudio.currentTime = 0;
      } catch (e) {}
      try {
        if (state.voiceMode.currentAudio.src && state.voiceMode.currentAudio.src.startsWith('blob:')) {
          URL.revokeObjectURL(state.voiceMode.currentAudio.src);
        }
      } catch (e) {}
      state.voiceMode.currentAudio = null;
    }
  } catch (e) {
    console.error('Error stopping audio:', e);
  }

  try {
    // Stop media recorder if active
    if (state.voiceMode.mediaRecorder && state.voiceMode.mediaRecorder.state !== 'inactive') {
      try { state.voiceMode.mediaRecorder.stop(); } catch (e) {}
    }
  } catch (e) {
    console.error('Error stopping media recorder:', e);
  }
}

// Cleanup on page unload
window.addEventListener('beforeunload', stopAllVoiceActivities);

// Cleanup when page visibility changes
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopAllVoiceActivities();
  }
});

document.addEventListener('DOMContentLoaded', async () => {
  initUI();
  setupAuth();
  setupFeedbackUI();
  updateAdminUI();
  await loadRecipes();
  await loadAdminDishes();
  const path = (location.pathname.slice(1) || 'home');
  const route = ['home','recipes','recipe-detail','pantry','profile','feedback','admin'].includes(path) ? path : 'home';
  navigate(route);
  window.addEventListener('popstate', () => navigate((location.pathname.slice(1) || 'home')));
});

// Access control
function requireLogin(route) {
  const protectedRoutes = ['pantry','profile','feedback'];
  if (protectedRoutes.includes(route) && !state.currentUser) {
    const ov = document.querySelector('#authOverlay'); if (ov) { ov.style.display='flex'; ov.classList.remove('hidden'); }
    return 'home';
  }
  if (route === 'admin') {
    if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) {
      alert('Admin only'); return 'home';
    }
  }
  return route;
}

// UI helpers
function qs(s, el = document) { return el.querySelector(s); }
function qsa(s, el = document) { return Array.from(el.querySelectorAll(s)); }
function on(el, ev, fn) { el && el.addEventListener(ev, fn); }
function to_recipe_id(name) { return (name || '').toLowerCase().replace(/\s+/g, '-'); }

function parseIngredient(ingStr) {
  /**
   * Token-based parser to avoid mangled letters.
   * Finds qty/unit tokens and removes them, preserving the remaining tokens as the name.
   */
  if (!ingStr || typeof ingStr !== 'string') return { name: '', qty: '', unit: '' };
  let s = ingStr.trim();
  if (!s) return { name: '', qty: '', unit: '' };

  // Normalize some punctuation
  s = s.replace(/[(),]/g, ' ').replace(/\s+/g, ' ').trim();

  const units = ['kg','g','mg','lb','oz','cup','cups','tbsp','tbs','tsp','ml','l','litre','liter','piece','pieces','pinch','dash','handful','clove','cloves','leaf','leaves','stick','sticks','strand','strands','inch','cm','mm'];
  const unitSet = new Set(units.map(u => u.toLowerCase()));

  const tokens = s.split(/\s+/);
  let qty = '';
  let unit = '';
  let qtyIndex = -1;
  let unitIndex = -1;

  const numRe = /^[0-9]+(?:[\.\/][0-9]+)?$/; // 1, 1.5, 1/2
  const attachedRe = /^([0-9]+(?:[\.\/][0-9]+)?)([a-zA-Z]+)$/; // 1G or 1g

  // First pass: find token that is number or attached number+unit
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (numRe.test(tk)) {
      qty = tk; qtyIndex = i;
      // check next token for unit
      if (i + 1 < tokens.length && unitSet.has(tokens[i+1].toLowerCase())) { unit = tokens[i+1].toLowerCase(); unitIndex = i+1; }
      break;
    }
    const m = tk.match(attachedRe);
    if (m) {
      qty = m[1]; unit = m[2].toLowerCase(); qtyIndex = i; unitIndex = i; break;
    }
    // detect units alone with adjacent quantity after
    if (unitSet.has(tk.toLowerCase())) {
      // if previous token is number, use that
      if (i - 1 >= 0 && numRe.test(tokens[i-1])) { qty = tokens[i-1]; qtyIndex = i-1; unit = tk.toLowerCase(); unitIndex = i; break; }
      // if next token is number, unit-before-qty style
      if (i + 1 < tokens.length && numRe.test(tokens[i+1])) { qty = tokens[i+1]; qtyIndex = i+1; unit = tk.toLowerCase(); unitIndex = i; break; }
    }
  }

  // If not found, attempt to detect patterns like '1 G' where 'G' alone might be uppercase
  if (!qty) {
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (attachedRe.test(t)) { const mm = t.match(attachedRe); qty = mm[1]; unit = mm[2].toLowerCase(); qtyIndex = i; unitIndex = i; break; }
    }
  }

  // Build name tokens excluding qty/unit indices
  const nameTokens = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i === qtyIndex || i === unitIndex) continue;
    // Skip lone hyphens/slashes and stray plural marker 's'
    const tk = tokens[i];
    if (/^[-:\/]$/.test(tk)) continue;
    if (/^s\.?$/i.test(tk)) continue;
    nameTokens.push(tk);
  }

  const name = nameTokens.join(' ').trim();

  // parse qty numeric if present
  let qtyVal = '';
  if (qty) {
    if (qty.includes('/')) {
      const p = qty.split('/'); qtyVal = (parseFloat(p[0]) || 0) / (parseFloat(p[1]) || 1);
    } else { qtyVal = parseFloat(qty); }
  }

  return { name: name || ingStr.replace(/\s+/g,' ').trim(), qty: qty ? qtyVal : '', unit: unit || '' };
}

function navigate(route) {
  route = requireLogin(route);
  qsa('.view').forEach(v => { v.classList.remove('active'); v.style.display='none'; });
  const el = qs(`#${route}`);
  if (el) { el.classList.add('active'); el.style.display='block'; }
  qsa('.nav-link').forEach(a => a.classList.toggle('active', a.dataset.route === route));
  try { history.pushState({}, '', `/${route}`); } catch {}
  if (route === 'home') renderHome();
  if (route === 'recipes') renderRecipes();
  if (route === 'recipe-detail') {
    if (state.selectedRecipe) renderRecipeDetail(state.selectedRecipe);
    else qs('#recipeDetail').innerHTML = '<div class="muted">Select a recipe from Home or Recipes.</div>';
  }
  if (route === 'pantry' && typeof pantryManager !== 'undefined') {
    pantryManager.initialize();
  }
  if (route === 'feedback') {
    loadFeedbackPage();
  }
  if (route === 'admin') renderAdmin();
}

function attachAdminDishListeners() {
  qsa('.admin-recipe').forEach(card => {
    card.addEventListener('click', (e) => {
      e.preventDefault();
      const dishName = card.dataset.dishName;
      const btn = card.querySelector('.voice-btn');
      if (e.target === btn || btn.contains(e.target)) {
        startAdminDishVoiceMode(dishName);
      }
    });
  });
}

function setupFeedbackUI() {
  on(qs('#voiceFeedbackClose'), 'click', hideVoiceFeedback);
}

function initUI() {
  document.addEventListener('click', (e) => {
    const nav = e.target.closest('.nav-link');
    if (nav) { e.preventDefault(); navigate(nav.dataset.route); return; }
    const card = e.target.closest('.recipe-card');
    if (card) {
      const id = card.dataset.id || card.dataset.adminDish;
      // try adminDishes first
      const adm = state.adminDishes.find(r => r.id === id);
      if (adm) {
        // Build a minimal recipe object for detail view
        // Use parsed ingredients if available, otherwise parse from string
        let ing_objs = [];
        if (adm.ingredients_parsed && Array.isArray(adm.ingredients_parsed)) {
          ing_objs = adm.ingredients_parsed;
        } else {
          ing_objs = (adm.ingredients || '').split(',').map(i => parseIngredient(i.trim()));
        }

        state.selectedRecipe = {
          id: adm.id,
          name: adm.name,
          cuisine: adm.cuisine || 'Indian',
          time: adm.time || '',
          img: adm.photo || adm.img || '',
          ingredients: ing_objs,
          basic_ingredients: [],
          steps: (adm.steps && Array.isArray(adm.steps) && adm.steps.length > 0) ? adm.steps : (adm.instructions || '').split(/\.|\n/).map(s=>s.trim()).filter(Boolean),
          base_servings: 2
        };
        navigate('recipe-detail');
      } else {
        const rec = state.recipes.find(r => r.id === id);
        if (rec) { state.selectedRecipe = rec; navigate('recipe-detail'); }
      }
    }
  });
  on(qs('#authClose'), 'click', hideAuth);
  on(qs('#authLogin'), 'click', login);
  on(qs('#authRegister'), 'click', registerUser);
  on(qs('#submitFb'), 'click', submitFeedback);
  // Search functionality for both home and recipes pages
  on(qs('#searchBox'), 'input', () => {
    // Sync search box values
    const homeSearchValue = qs('#searchBox')?.value || '';
    const recipesSearchBox = qs('#recipesSearchBox');
    if (recipesSearchBox) {
      recipesSearchBox.value = homeSearchValue;
    }
    renderRecipes();
  });

  on(qs('#recipesSearchBox'), 'input', () => {
    // Sync search box values
    const recipesSearchValue = qs('#recipesSearchBox')?.value || '';
    const homeSearchBox = qs('#searchBox');
    if (homeSearchBox) {
      homeSearchBox.value = recipesSearchValue;
    }
    renderRecipes();
  });

}

// Data
async function loadRecipes() {
  try {
    const res = await fetch(`${API}/api/recipes`);
    const data = await res.json();
    state.recipes = data.map(r => ({ ...r, id: r.id || (r.name||'').toLowerCase().replace(/ /g,'-') }));
    state.allRecipes = [...state.recipes];
  } catch (e) { console.error('Failed to load recipes', e); }
}

async function loadAdminDishes() {
  try {
    const res = await fetch(`${API}/api/admin/dishes/public`);
    const data = await res.json();
    state.adminDishes = data.map(d => ({ ...d, id: (d.name||'').toLowerCase().replace(/ /g,'-') }));
    renderAdminDishes();
    renderHome();
    renderRecipes();
  } catch (e) { console.error('Failed to load admin dishes', e); }
}

function renderAdminDishes() {
  const container = qs('#adminDishesList');
  if (!container) return;
  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) {
    container.innerHTML = '<div class="muted">Admin access only. Please login as admin.</div>';
    return;
  }
  if (!state.adminDishes || state.adminDishes.length === 0) {
    container.innerHTML = '<div class="muted">No admin-added dishes yet.</div>';
    return;
  }

  container.innerHTML = state.adminDishes.map(d => `
    <div class="recipe-card admin-recipe" data-admin-dish="${d.id}" data-dish-name="${escapeHtml(d.name)}" style="position:relative">
      <img src="${getImgSrc(d)}" alt="${escapeHtml(d.name)}"/>
      <div class="recipe-info">
        <div class="row" style="justify-content:space-between">
          <div class="recipe-title">${escapeHtml(d.name)}</div>
          <button class="btn-small voice-btn">🎤 Cook Now</button>
        </div>
        <div style="margin-top:8px"><button class="btn alt btn-delete" data-name="${escapeHtml(d.name)}">Remove</button></div>
      </div>
    </div>
  `).join('');

  attachImageErrorHandlers();

  // attach delete handlers
  qsa('.btn-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const name = btn.dataset.name;
      if (!confirm('Remove recipe "' + name + '"? This will delete from admin list and site.')) return;
      await adminRemoveDish(name);
    });
  });

  attachAdminDishListeners();
}

async function adminRemoveDish(name) {
  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) { alert('Admin only'); return; }
  try {
    const res = await fetch(`${API}/api/admin/dishes/delete?admin=${encodeURIComponent(state.currentUser.email)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name })
    });
    const data = await res.json();
    if (!res.ok) { alert(data.error || 'Delete failed'); return; }
    // refresh lists
    await loadAdminDishes();
    await loadRecipes();
    renderHome();
    alert('Removed');
  } catch (e) {
    console.error('Remove error', e); alert('Remove failed');
  }
}

function getImgSrc(r) {
  const defaultImg = `${API}/static/images/Masala_Dosa.jpg`;
  if (!r) return defaultImg;
  if (r.img) return r.img.startsWith('/') ? `${API}${r.img}` : `${API}/static/images/${r.img}`;
  if (r.photo) return r.photo.startsWith('/') ? `${API}${r.photo}` : `${API}/static/uploads/${r.photo}`;
  return defaultImg;
}

// Add onerror handler to recipe card images after rendering
function attachImageErrorHandlers() {
  document.querySelectorAll('.recipe-card img, .detail-img').forEach(img => {
    img.onerror = function() {
      this.src = `${API}/static/images/Masala_Dosa.jpg`;
    };
  });
}

// Render
function renderHome() {
  const grid = qs('#featuredGrid');
  if (!grid) return;

  // Fetch and display top-rated recipes
  (async () => {
    try {
      const res = await fetch(`${API}/api/recipes-by-rating?limit=8`);
      const topRatedRecipes = await res.json();

      if (topRatedRecipes && topRatedRecipes.length > 0) {
        grid.innerHTML = topRatedRecipes.map(d => `
          <div class="recipe-card" data-id="${d.id}" data-admin-dish="${d.id}">
            <img src="${d.img ? (d.img.startsWith('/') ? API + d.img : API + '/static/uploads/' + d.img) : API + '/static/images/default-recipe.jpg'}" alt="${escapeHtml(d.name)}"/>
            <div class="recipe-info">
              <div class="row" style="justify-content:space-between;align-items:center">
                <div>
                  <div class="recipe-title">${escapeHtml(d.name)}</div>
                  <div class="muted" style="font-size:12px;margin-top:4px">⭐ ${d.average_rating || 0} (${d.rating_count || 0} ratings)</div>
                </div>
              </div>
            </div>
          </div>
        `).join('');
        attachImageErrorHandlers();
      } else {
        // Fallback to admin dishes if no rated recipes yet
        const items = state.adminDishes.slice(0, 8);
        grid.innerHTML = items.map(d => `
          <div class="recipe-card" data-id="${d.id}" data-admin-dish="${d.id}">
            <img src="${getImgSrc(d)}" alt="${escapeHtml(d.name)}"/>
            <div class="recipe-info">
              <div class="row" style="justify-content:space-between">
                <div class="recipe-title">${escapeHtml(d.name)}</div>
              </div>
            </div>
          </div>
        `).join('');
        attachImageErrorHandlers();
      }
    } catch (e) {
      console.error('Error loading top-rated recipes', e);
      // Fallback
      const items = state.adminDishes.slice(0, 8);
      grid.innerHTML = items.map(d => `
        <div class="recipe-card" data-id="${d.id}" data-admin-dish="${d.id}">
          <img src="${getImgSrc(d)}" alt="${escapeHtml(d.name)}"/>
          <div class="recipe-info">
            <div class="row" style="justify-content:space-between">
              <div class="recipe-title">${escapeHtml(d.name)}</div>
            </div>
          </div>
        </div>
      `).join('');
      attachImageErrorHandlers();
    }
  })();
}

function matchesSearch(dish, searchQuery) {
  if (!searchQuery) return true;

  const query = searchQuery.toLowerCase().trim();
  const dishName = (dish.name || '').toLowerCase();
  const ingredients = (dish.ingredients || '').toLowerCase();
  const cuisine = (dish.cuisine || '').toLowerCase();

  // Split query into words for partial matching
  const queryWords = query.split(/\s+/).filter(w => w.length > 0);

  // Check if all query words match somewhere in the dish
  return queryWords.every(word => {
    // Check exact word boundary match in name
    const nameWords = dishName.split(/\s+/);
    if (nameWords.some(nameWord => nameWord.startsWith(word))) return true;

    // Check substring match in name
    if (dishName.includes(word)) return true;

    // Check ingredients
    if (ingredients.includes(word)) return true;

    // Check cuisine
    if (cuisine.includes(word)) return true;

    return false;
  });
}

function renderRecipes() {
  const grid = qs('#recipesGrid');
  if (!grid) return;
  // Get search value from either search box (prefer recipes page search box if it exists and has value)
  const recipesSearchBox = qs('#recipesSearchBox');
  const homeSearchBox = qs('#searchBox');
  const q = (recipesSearchBox?.value || homeSearchBox?.value || '').trim();

  let filtered = state.adminDishes;
  if (q) {
    filtered = state.adminDishes.filter(d => matchesSearch(d, q));
  }
  grid.innerHTML = filtered.map(d => `
    <div class="recipe-card" data-id="${d.id}" data-admin-dish="${d.id}">
      <img src="${getImgSrc(d)}" alt="${escapeHtml(d.name)}"/>
      <div class="recipe-info">
        <div class="row" style="justify-content:space-between">
          <div class="recipe-title">${escapeHtml(d.name)}</div>
        </div>
      </div>
    </div>
  `).join('');
  attachImageErrorHandlers();
}

function renderRecipeDetail(r) {
  const wrap = qs('#recipeDetail');
  if (!wrap) return;

  state.appliedSubstitutions = {};
  state.scaledIngredients = [];

  const ing = (r.ingredients||[]).map(i => `<div class="row ingredient-item" style="justify-content:space-between" data-ingredient="${escapeHtml(i.name)}"><div>${escapeHtml(i.name)}</div><div class="muted">${escapeHtml(i.qty)} ${escapeHtml(i.unit||'')}</div></div>`).join('');
  const basic = (r.basic_ingredients||[]).map(i => `<div class="row ingredient-item" style="justify-content:space-between" data-ingredient="${escapeHtml(i.name)}"><div>${escapeHtml(i.name)}</div><div class="muted">${escapeHtml(i.qty)} ${escapeHtml(i.unit||'')}</div></div>`).join('');
  const steps = (r.steps||[]).map((s,i)=>`<div class="step" data-step="${i}"><div class="step-content">Step ${i+1}. ${escapeHtml(s)}</div><button class="btn btn-small done-step" data-step="${i}" aria-label="Done step ${i+1}">Done</button></div>`).join('');

  wrap.innerHTML = `
    <div class="card" style="margin-bottom:16px;padding:12px;background:#e8f5e9;border:1px solid #81c784">
      <div class="row" style="justify-content:space-between;align-items:center;gap:12px">
        <div>
          <strong style="color:#2e7d32">🎤 Voice Mode</strong>
          <div class="muted" style="font-size:12px;margin-top:4px">Click Start to begin voice-guided cooking</div>
        </div>
        <div id="voice-status" class="muted" style="min-width:120px;text-align:right;padding:6px 8px;background:#fff;border-radius:6px">Idle</div>
      </div>
      <div class="row" style="margin-top:12px;gap:8px">
        <button class="btn" id="startVoice" style="flex:1">▶ Start Voice Mode</button>
        <button class="btn alt" id="stopVoice" style="flex:1">■ Stop</button>
      </div>
    </div>

    <div class="recipe-hero">
      <img src="${getImgSrc(r)}" alt="${escapeHtml(r.name)}" class="detail-img"/>
      <div>
        <h2 style="margin:0 0 4px">${escapeHtml(r.name)}</h2>
        <div class="muted">Cuisine: ${escapeHtml(r.cuisine||'')}</div>

        <div class="card serving-control" style="margin-top:12px;padding:12px">
          <div style="margin-bottom:12px">
            <label for="servings" style="font-weight:600;display:block;margin-bottom:6px">Adjust Servings (1-10)</label>
            <div class="row" style="gap:8px">
              <input type="number" id="servings" min="1" max="10" value="${escapeHtml(String(r.base_servings||2))}" style="width:100px;padding:8px">
              <button class="btn" id="applyServings">Scale Ingredients</button>
            </div>
          </div>
          <div id="scaledIngredients" class="scaled-ingredients-list"></div>
        </div>

        <h4 style="margin-top:16px">Ingredients</h4>
        <div class="grid" style="grid-template-columns:1fr">${ing || '<div class="muted">No ingredients</div>'}</div>

        <div id="substitutionsSection" class="card" style="margin-top:16px;padding:12px;display:none">
          <h4 style="margin-top:0">Ingredient Substitutions</h4>
          <p class="muted" style="font-size:13px">Don't have an ingredient? Here are great alternatives:</p>
          <div id="substitutionsList" class="substitutions-list"></div>
        </div>

        <h4 style="margin-top:16px">Steps</h4>
        <div id="stepsBox" class="grid" style="grid-template-columns:1fr">${steps || '<div class="muted">No steps</div>'}</div>


        <div class="card" id="feedbackCard" style="margin-top:12px">
          <h4 style="margin-top:0">Cooking Feedback (optional)</h4>
          <div class="muted" style="font-size:13px;margin-bottom:12px">After cooking, rate the dish and share your experience!</div>

          <div style="margin-bottom:12px">
            <div style="font-weight:600;margin-bottom:8px">Rate this dish ⭐</div>
            <div class="row" style="gap:6px" id="ratingStars">
              <button class="btn-star" data-rating="1" style="font-size:24px;background:none;border:none;cursor:pointer;padding:4px">☆</button>
              <button class="btn-star" data-rating="2" style="font-size:24px;background:none;border:none;cursor:pointer;padding:4px">☆</button>
              <button class="btn-star" data-rating="3" style="font-size:24px;background:none;border:none;cursor:pointer;padding:4px">☆</button>
              <button class="btn-star" data-rating="4" style="font-size:24px;background:none;border:none;cursor:pointer;padding:4px">☆</button>
              <button class="btn-star" data-rating="5" style="font-size:24px;background:none;border:none;cursor:pointer;padding:4px">☆</button>
            </div>
            <div id="ratingText" class="muted" style="font-size:12px;margin-top:6px">Click to rate</div>
          </div>

          <div class="row" style="gap:8px;margin-bottom:10px">
            <div>
              <div style="font-weight:600;margin-bottom:6px">Salt</div>
              <div class="row" style="gap:6px">
                <button class="btn-small" data-feedback-salt="-1">Too little</button>
                <button class="btn-small" data-feedback-salt="0">Perfect</button>
                <button class="btn-small" data-feedback-salt="1">Too much</button>
              </div>
            </div>
            <div>
              <div style="font-weight:600;margin-bottom:6px">Spice</div>
              <div class="row" style="gap:6px">
                <button class="btn-small" data-feedback-spice="-1">Too mild</button>
                <button class="btn-small" data-feedback-spice="0">Perfect</button>
                <button class="btn-small" data-feedback-spice="1">Too spicy</button>
              </div>
            </div>
          </div>

          <div style="margin-top:10px" class="row">
            <textarea id="feedbackNotes" placeholder="Optional notes (taste, substitutions used)" style="flex:1;padding:8px;border-radius:8px;border:1px solid #e2e8f0"></textarea>
            <button class="btn" id="submitFeedback">Submit</button>
          </div>
          <div id="feedbackMsg" class="muted" style="margin-top:8px;display:none"></div>
        </div>
      </div>
    </div>
  `;

  attachImageErrorHandlers();

  loadSubstitutions(r);

  on(qs('#applyServings'), 'click', async () => {
    const n = parseInt(qs('#servings').value || '2', 10);
    await applyServingsValue(n);
  });

  on(qs('#startVoice'), 'click', startVoiceMode);
  on(qs('#stopVoice'), 'click', stopVoiceMode);

  // Attach Done button handlers for each step (fallback when voice doesn't work)
  qsa('.done-step').forEach(btn => btn.addEventListener('click', async (e) => {
    try {
      const stepIndex = parseInt(btn.dataset.step || '0', 10);
      // If voice mode is active and in waiting state, clear waiting and advance; otherwise, just advance visually
      const recipeIdLocal = state.selectedRecipe?.id || '';
      // ensure ctx and selectedRecipe exist
      if (!state.voiceMode.ctx) state.voiceMode.ctx = { phase: 'cooking', current_step: 0 };
      // set current step to clicked step if mismatch
      state.voiceMode.ctx.current_step = stepIndex;

      // call shared advance logic
      if (typeof advanceStepLocal === 'function') {
        await advanceStepLocal(recipeIdLocal);
      } else {
        // fallback: fire backend next and update UI
        fetch(`${API}/api/coach`, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ recipeId: recipeIdLocal, command: 'next', user: state.currentUser?.email || '' }) }).catch(()=>{});
      }
    } catch (err) { console.error('Done button error', err); }
  }));

  // Attach Feedback card handlers (if present)
  const fbCard = qs('#feedbackCard');
  if (fbCard) {
    let saltVal = 0, spiceVal = 0, ratingVal = 0;

    // Star rating handler
    fbCard.querySelectorAll('[data-rating]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        ratingVal = parseInt(e.currentTarget.dataset.rating || '0', 10);
        fbCard.querySelectorAll('[data-rating]').forEach((b, idx) => {
          b.textContent = (idx < ratingVal) ? '★' : '☆';
        });
        const ratingText = qs('#ratingText');
        if (ratingText) {
          ratingText.textContent = `${ratingVal} star${ratingVal !== 1 ? 's' : ''} - ${['', 'Poor', 'Fair', 'Good', 'Very Good', 'Excellent'][ratingVal]}`;
        }
      });
    });

    fbCard.querySelectorAll('[data-feedback-salt]').forEach(b => b.addEventListener('click', (e)=>{
      saltVal = parseInt(e.currentTarget.dataset.feedbackSalt || '0',10);
      fbCard.querySelectorAll('[data-feedback-salt]').forEach(x=>x.classList.remove('selected'));
      e.currentTarget.classList.add('selected');
    }));
    fbCard.querySelectorAll('[data-feedback-spice]').forEach(b => b.addEventListener('click', (e)=>{
      spiceVal = parseInt(e.currentTarget.dataset.feedbackSpice || '0',10);
      fbCard.querySelectorAll('[data-feedback-spice]').forEach(x=>x.classList.remove('selected'));
      e.currentTarget.classList.add('selected');
    }));
    on(qs('#submitFeedback'), 'click', async () => {
      try {
        if (!state.currentUser || !state.currentUser.email) { alert('Please login to submit feedback'); return; }
        const notes = qs('#feedbackNotes').value || '';
        const recipeIdLocal = state.selectedRecipe?.id || '';
        const res = await fetch(`${API}/api/cooking-feedback/${recipeIdLocal}?user=${encodeURIComponent(state.currentUser.email)}`, {
          method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ salt: saltVal, spice: spiceVal, notes, rating: ratingVal, servings: state.voiceMode.ctx?.servings || getCurrentServings() })
        });
        const data = await res.json();
        qs('#feedbackMsg').style.display='block';
        qs('#feedbackMsg').textContent = data.message || (data.success ? 'Feedback recorded - Thank you!' : 'Failed');
        // Reset form
        if (data.success) {
          ratingVal = 0;
          saltVal = 0;
          spiceVal = 0;
          fbCard.querySelectorAll('[data-rating]').forEach(b => b.textContent = '☆');
          fbCard.querySelectorAll('[data-feedback-salt], [data-feedback-spice]').forEach(x => x.classList.remove('selected'));
          qs('#feedbackNotes').value = '';
          qs('#ratingText').textContent = 'Click to rate';
        }
      } catch (e) { console.error('Submit feedback error', e); qs('#feedbackMsg').style.display='block'; qs('#feedbackMsg').textContent = 'Failed to submit feedback'; }
    });
  }
}

async function loadSubstitutions(recipe) {
  try {
    const res = await fetch(`${API}/api/recipes/${recipe.id || to_recipe_id(recipe.name)}/substitutions`, {
      method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok) return;

    state.recipeSubstitutions = data.substitutions || {};
    renderSubstitutions();
  } catch (e) {
    console.error('Error loading substitutions:', e);
  }
}

function renderSubstitutions() {
  const subsSection = qs('#substitutionsSection');
  const subsList = qs('#substitutionsList');

  if (!subsList || Object.keys(state.recipeSubstitutions).length === 0) {
    if (subsSection) subsSection.style.display = 'none';
    return;
  }

  let subsHtml = '';
  for (const [ingredient, alternatives] of Object.entries(state.recipeSubstitutions)) {
    subsHtml += `
      <div class="substitution-group" style="margin-bottom:12px;padding:10px;background:#f8fafc;border-radius:8px">
        <div style="font-weight:600;color:var(--accent);margin-bottom:6px">${escapeHtml(ingredient)}</div>
        <div class="row" style="gap:6px;flex-wrap:wrap">
    `;
    for (const alt of alternatives) {
      const isSelected = state.appliedSubstitutions[ingredient] === alt;
      subsHtml += `
        <button class="btn-sub ${isSelected ? 'selected' : ''}" data-ingredient="${escapeHtml(ingredient)}" data-substitute="${escapeHtml(alt)}">
          ${escapeHtml(alt)}
        </button>
      `;
    }
    subsHtml += `
        </div>
      </div>
    `;
  }

  subsList.innerHTML = subsHtml;
  if (subsSection) subsSection.style.display = 'block';

  qsa('.btn-sub').forEach(btn => {
    btn.addEventListener('click', () => {
      const ingredient = btn.dataset.ingredient;
      const substitute = btn.dataset.substitute;
      state.appliedSubstitutions[ingredient] = substitute;
      renderSubstitutions();
      updateRecipeStepsWithSubstitutions();
    });
  });
}

function updateRecipeStepsWithSubstitutions() {
  const stepsBox = qs('#stepsBox');
  if (!stepsBox || !state.selectedRecipe) return;

  let steps = (state.selectedRecipe.steps || []);
  let updatedSteps = steps.map(step => {
    let updatedStep = step;
    for (const [original, substitute] of Object.entries(state.appliedSubstitutions)) {
      const regex = new RegExp(`\\b${original}\\b`, 'gi');
      updatedStep = updatedStep.replace(regex, substitute);
    }
    return updatedStep;
  });

  const stepsHtml = updatedSteps.map((s, i) => `<div class="step" data-step="${i}">Step ${i+1}. ${escapeHtml(s)}</div>`).join('');
  stepsBox.innerHTML = stepsHtml || '<div class="muted">No steps</div>';
}

// Auth helpers
function updateGreetingBanner() {
  const banner = qs('#greetingBanner');
  const greetingText = qs('#greetingText');
  if (!banner) return;

  if (state.currentUser && state.currentUserName) {
    greetingText.textContent = `Good to see you, ${escapeHtml(state.currentUserName)}!`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function setupAuthUI() {
  // Toggle between login and register mode
  const nameField = qs('#authNameGroup');
  const registerBtn = qs('#authRegister');
  const loginBtn = qs('#authLogin');
  let isRegisterMode = false;

  if (registerBtn) {
    registerBtn.addEventListener('click', (e) => {
      e.preventDefault();
      isRegisterMode = !isRegisterMode;
      if (nameField) {
        nameField.style.display = isRegisterMode ? 'block' : 'none';
      }
      registerBtn.textContent = isRegisterMode ? 'Back to Login' : 'Register';
      loginBtn.textContent = isRegisterMode ? 'Create Account' : 'Login';
      if (isRegisterMode) {
        qs('#authName').focus();
      }
    });
  }
}

// Auth/Pantry/Feedback minimal
async function login() {
  const email = qs('#authEmail')?.value?.trim();
  const pass = qs('#authPass')?.value?.trim();
  const name = qs('#authName')?.value?.trim() || email.split('@')[0];
  const err = qs('#authErr');
  const nameField = qs('#authNameGroup');
  const isRegisterMode = nameField && nameField.style.display !== 'none';

  if (!email || !pass) { if (err) { err.textContent = 'Enter email and password'; err.classList.remove('hidden'); } return; }

  if (isRegisterMode && !name) { if (err) { err.textContent = 'Please enter your name'; err.classList.remove('hidden'); } return; }

  const endpoint = isRegisterMode ? '/api/auth/register' : '/api/auth/login';
  const body = isRegisterMode ? { email, pass, name } : { email, pass };

  const res = await fetch(`${API}${endpoint}`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
  const data = await res.json();

  if (!res.ok || !data.success) {
    if (err) { err.textContent = data.error || (isRegisterMode ? 'Registration failed' : 'Login failed'); err.classList.remove('hidden'); }
    return;
  }

  if (isRegisterMode) {
    if (err) { err.textContent = 'Account created! Logging you in...'; err.classList.remove('hidden'); }
    // Auto-login after registration
    setTimeout(() => {
      qs('#authName').value = '';
      qs('#authEmail').value = '';
      qs('#authPass').value = '';
      const nameField = qs('#authNameGroup');
      if (nameField) nameField.style.display = 'none';
      qs('#authRegister').textContent = 'Register';
      qs('#authLogin').textContent = 'Login';
    }, 1500);
    return;
  }

  // persist token + user + name
  try {
    localStorage.setItem('token', data.token);
    localStorage.setItem('user', JSON.stringify(data.user));
    localStorage.setItem('userName', name);
  } catch(e){}

  state.currentUser = { email: data.user.email, isAdmin: data.user.isAdmin || false };
  state.currentUserName = name;

  if (typeof pantryManager !== 'undefined') { pantryManager.initialize(); }
  hideAuth(); updateAdminUI(); updateGreetingBanner(); renderProfile();
}

async function registerUser() {
  // This function is now handled by the login function with mode toggle
}

async function logout() {
  const token = localStorage.getItem('token');
  try {
    await fetch(`${API}/api/auth/logout`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ token }) });
  } catch(e){}
  localStorage.removeItem('token'); localStorage.removeItem('user'); localStorage.removeItem('userName');
  state.currentUser = null;
  state.currentUserName = null;
  if (typeof pantryManager !== 'undefined') { pantryManager.initialize(); }
  updateAdminUI(); updateGreetingBanner(); renderProfile(); alert('Logged out');
}

async function restoreAuth() {
  const token = localStorage.getItem('token');
  const userName = localStorage.getItem('userName');
  if (!token) return;
  try {
    const res = await fetch(`${API}/api/auth/me`, { headers: { 'Authorization': 'Bearer ' + token } });
    const data = await res.json();
    if (res.ok && data.success) {
      state.currentUser = { email: data.user.email, isAdmin: data.user.isAdmin || false };
      state.currentUserName = userName || data.user.email.split('@')[0];
      if (typeof pantryManager !== 'undefined') { pantryManager.initialize(); }
      updateAdminUI(); updateGreetingBanner(); renderProfile();
    } else {
      localStorage.removeItem('token'); localStorage.removeItem('user'); localStorage.removeItem('userName');
    }
  } catch(e) { localStorage.removeItem('token'); localStorage.removeItem('user'); localStorage.removeItem('userName'); }
}
async function submitFeedback() {
  const text = qs('#fbText')?.value?.trim();
  if (!text) return alert('Enter feedback');
  await fetch(`${API}/api/feedback`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ text, user: state.currentUser?.email || 'guest' }) });
  alert('Thanks!'); qs('#fbText').value='';
}

async function loadFeedbackPage() {
  // Populate recipe dropdown
  const select = qs('#feedbackRecipeSelect');
  if (!select) return;

  try {
    // Get all recipes (both admin and base)
    const allRecipes = [...(state.adminDishes || []), ...(state.recipes || [])];

    select.innerHTML = '<option value="">-- Choose a recipe --</option>' +
      allRecipes.map(r => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');

    // Handle selection
    select.addEventListener('change', async (e) => {
      const recipeId = e.target.value;
      if (!recipeId) {
        qs('#feedbackDetailsView').style.display = 'none';
        return;
      }

      const recipe = allRecipes.find(r => r.id === recipeId);
      if (!recipe) return;

      qs('#selectedRecipeName').textContent = recipe.name;
      qs('#feedbackDetailsView').style.display = 'block';

      try {
        const ratingsRes = await fetch(`${API}/api/recipes/${recipeId}/ratings`);
        const ratingsData = await ratingsRes.json();
        const avgRes = await fetch(`${API}/api/recipes/${recipeId}/avg-rating`);
        const avgData = await avgRes.json();

        // Display summary
        const summary = qs('#recipeRatingSummary');
        if (avgData.average > 0) {
          summary.innerHTML = `⭐ Average Rating: <strong>${avgData.average}</strong>/5 · <strong>${avgData.count}</strong> user${avgData.count !== 1 ? 's' : ''} rated`;
        } else {
          summary.textContent = 'No ratings yet';
        }

        // Display feedback list
        const feedbacksList = qs('#feedbacksList');
        if (!ratingsData.ratings || ratingsData.ratings.length === 0) {
          feedbacksList.innerHTML = '<div class="muted">No feedback yet. Be the first to rate and review!</div>';
          return;
        }

        feedbacksList.innerHTML = ratingsData.ratings.map(rating => `
          <div style="border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <div>
                <strong style="color:#240b03">${'★'.repeat(rating.rating)}${'☆'.repeat(5-rating.rating)}</strong>
                <span class="muted" style="font-size:12px;margin-left:8px">${new Date(rating.created_at).toLocaleDateString()}</span>
              </div>
              <span class="muted" style="font-size:12px">${rating.user.split('@')[0]}</span>
            </div>
            ${rating.notes ? `<div style="color:#1f2937;font-size:13px;line-height:1.5">"${escapeHtml(rating.notes)}"</div>` : '<div class="muted" style="font-size:13px">(No comment)</div>'}
          </div>
        `).join('');
      } catch (e) {
        console.error('Error loading ratings', e);
        qs('#feedbacksList').innerHTML = '<div class="muted">Error loading feedback</div>';
      }
    });
  } catch (e) {
    console.error('Error loading feedback page', e);
  }
}

// Admin Dish Voice Mode
async function startAdminDishVoiceMode(dishName) {
  const dish = state.adminDishes.find(d => d.name === dishName);
  if (!dish) { alert('Dish not found'); return; }

  if (!state.currentUser) {
    alert('Please login to use voice mode');
    showAuth();
    return;
  }

  state.voiceMode.active = true;
  state.voiceMode.ctx = { phase: 'start', servings: null, ingredient_status: {}, current_step: 0, dishName: dishName };
  setVoiceStatus('Listening...');

  const recipeId = dishName.toLowerCase().replace(/ /g, '-');
  state.voiceMode.currentRecipeId = recipeId;

  // Build a selectedRecipe object so ingredients/steps are available for readouts
  let adm = state.adminDishes.find(d => d.id === recipeId || d.name === dishName);
  if (adm) {
    let ing_objs = [];
    if (adm.ingredients_parsed && Array.isArray(adm.ingredients_parsed)) {
      ing_objs = adm.ingredients_parsed;
    } else if (Array.isArray(adm.ingredients)) {
      ing_objs = adm.ingredients;
    } else if (adm.ingredients && typeof adm.ingredients === 'string') {
      ing_objs = adm.ingredients.split(',').map(i => parseIngredient(i.trim()));
    }

    state.selectedRecipe = {
      id: adm.id,
      name: adm.name,
      cuisine: adm.cuisine || 'Indian',
      time: adm.time || '',
      img: adm.photo || adm.img || '',
      ingredients: ing_objs,
      basic_ingredients: [],
      steps: (adm.steps && Array.isArray(adm.steps) && adm.steps.length > 0) ? adm.steps : (adm.instructions || '').split(/\.|\n/).map(s=>s.trim()).filter(Boolean),
      base_servings: 2
    };
  }

  // Send initial 'start' turn to backend to begin coaching flow
  try {
    const initRes = await fetch(`${API}/api/voice/chat`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ recipeId, turn: 'start', context: state.voiceMode.ctx || {}, user: state.currentUser?.email || '' })
    });
    const initData = await initRes.json();
    updateVoiceCtx(initData.context || {});
    if (initData.reply) {
      let reply = initData.reply || '';
      if (state.voiceMode.ctx?.phase === 'cooking' && isMultiStep(reply)) reply = extractFirstStep(reply);
      await speakText(reply);
    }
  } catch (e) {
    console.error('init chat error', e);
  }

  await captureAndSendTurn(recipeId);
}

// Voice
async function startVoiceMode() {
  if (!state.currentUser) { alert('Please login to use voice mode'); showAuth(); return; }
  if (!state.selectedRecipe && state.recipes.length) {
    state.selectedRecipe = state.recipes[0];
    renderRecipeDetail(state.selectedRecipe);
  }
  if (!state.selectedRecipe) return;

  state.voiceMode.active = true;
  state.voiceMode.ctx = { phase: 'start', servings: null, ingredient_status: {}, current_step: 0 };
  setVoiceStatus('Listening...');

  const recipeId = state.selectedRecipe?.id || '';
  state.voiceMode.currentRecipeId = recipeId;

  // Send initial 'start' turn to backend to begin coaching flow
  try {
    const initRes = await fetch(`${API}/api/voice/chat`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ recipeId, turn: 'start', context: state.voiceMode.ctx || {}, user: state.currentUser?.email || '' })
    });
    const initData = await initRes.json();
    updateVoiceCtx(initData.context || {});
    if (initData.reply) {
      let reply = initData.reply || '';
      if (state.voiceMode.ctx?.phase === 'cooking' && isMultiStep(reply)) reply = extractFirstStep(reply);
      await speakText(reply);
    }
  } catch (e) {
    console.error('init chat error', e);
  }

  if (supportsWebSpeech()) {
    startCommandRecognition();
  } else {
    await captureAndSendTurn();
  }
}
function stopVoiceMode() {
  // Immediately stop all voice activities
  console.log('Stopping voice mode...');
  state.voiceMode.active = false;

  // Stop speech synthesis immediately
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.pause();
  } catch(e){}

  // Stop recognition immediately
  try { stopCommandRecognition(); } catch(e){}

  // Stop media recorder immediately
  if (state.voiceMode.mediaRecorder && state.voiceMode.mediaRecorder.state !== 'inactive') {
    try { state.voiceMode.mediaRecorder.stop(); } catch (e) { console.error('Failed to stop mediaRecorder', e); }
  }

  // Pause and clear TTS audio immediately
  try {
    const a = state.voiceMode.currentAudio;
    if (a) {
      try { a.pause(); } catch(e){}
      try { a.currentTime = 0; } catch(e){}
      try { a.dispatchEvent(new Event('error')); } catch(e){}
      try { URL.revokeObjectURL(a.src); } catch(e){}
      state.voiceMode.currentAudio = null;
    }
  } catch (e) { console.error('Error stopping TTS audio', e); }

  // Clear all waiting/processing flags immediately
  state.voiceMode.waitingForConfirmation = false;
  state.voiceMode.waitingForCookingConfirmation = false;
  state.waitingForStepsReadout = false;
  state.voiceMode.recognitionActive = false;

  setVoiceStatus('Idle');
  console.log('Voice mode stopped completely');
}
function setVoiceStatus(t){
  const el=qs('#voice-status');
  if (el) el.textContent=t;
  const startBtn = qs('#startVoice');
  const stopBtn = qs('#stopVoice');
  if (state.voiceMode.active) {
    if (startBtn) {
      startBtn.textContent = '🔴 Recording...';
      startBtn.disabled = true;
    }
    if (stopBtn) stopBtn.disabled = false;
  } else {
    if (startBtn) {
      startBtn.textContent = '▶ Start Voice Mode';
      startBtn.disabled = false;
    }
    if (stopBtn) stopBtn.disabled = true;
  }
}

function supportsWebSpeech() {
  return ('webkitSpeechRecognition' in window) || ('SpeechRecognition' in window);
}

function getCurrentServings() {
  const input = qs('#servings');
  const v = parseInt(input?.value || '0', 10);
  if (!isNaN(v) && v >= 1 && v <= 10) return v;
  return state.voiceMode?.ctx?.servings || state.selectedRecipe?.base_servings || 2;
}

// update voiceMode.ctx safely, avoiding regressions from cooking -> servings
function updateVoiceCtx(newCtx) {
  if (!newCtx || typeof newCtx !== 'object') return;
  if (!state.voiceMode.ctx) state.voiceMode.ctx = {};
  const prev = state.voiceMode.ctx || {};
  const incoming = Object.assign({}, newCtx);
  // Prevent regressing phase once cooking started
  const phaseOrder = { start: 0, servings: 1, ingredients_check: 2, cooking: 3, feedback: 4 };
  if (prev.phase && incoming.phase) {
    try {
      if ((phaseOrder[prev.phase] || 0) > (phaseOrder[incoming.phase] || 0)) {
        // keep previous (higher) phase
        incoming.phase = prev.phase;
      }
    } catch (e) {}
  }
  state.voiceMode.ctx = Object.assign({}, prev, incoming);
}

// Global helper to scale and render ingredients; used by voice and UI
async function applyServingsValue(n) {
  if (!state.selectedRecipe) return;
  if (isNaN(n) || n < 1 || n > 10) { alert('Enter 1–10'); return; }
  qs('#servings').value = String(n);
  try {
    const res = await fetch(`${API}/api/recipes/${state.selectedRecipe.id}/scale`, {
      method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ servings: n })
    });
    const data = await (async ()=>{ try { return await res.json(); } catch(e){ return { error: 'Invalid server response' }; } })();
    if (!res.ok) { alert(data.error || 'Failed to scale'); return; }

    state.scaledIngredients = [...(data.ingredients||[]), ...(data.basic_ingredients||[])];

    const items = (data.ingredients||[]).map((ing, idx)=>`<div class="scaled-ingredient-card" data-idx="${idx}" data-type="ingredient"><div class="ingredient-quantity"><input type="text" class="ingredient-qty-input" value="${escapeHtml(String(ing.qty))}" placeholder="qty"/> <input type="text" class="ingredient-unit-input" value="${escapeHtml(ing.unit||'')}" placeholder="unit" style="width:70px"/></div><div class="ingredient-name"><strong>${escapeHtml(ing.name)}</strong></div></div>`).join('');
   const basics = (data.basic_ingredients||[]).map((ing, idx)=>`<div class="scaled-ingredient-card" data-idx="${idx + (data.ingredients||[]).length}" data-type="basic"><div class="ingredient-quantity"><input type="text" class="ingredient-qty-input" value="${escapeHtml(String(ing.qty))}" placeholder="qty"/> <input type="text" class="ingredient-unit-input" value="${escapeHtml(ing.unit||'')}" placeholder="unit" style="width:70px"/></div><div class="ingredient-name"><strong>${escapeHtml(ing.name)}</strong></div></div>`).join('');
    const hr = data.ingredient_quantities||{};
    const hrText = Object.keys(hr).length ? `<div class="muted" style="margin-top:6px;font-size:12px">Approx: ${escapeHtml(Object.entries(hr).map(([k,v])=>`${k}: ${v}`).join(' ; '))}</div>` : '';
    const scaledHtml = `<div style="margin-top:8px"><h5 style="margin:0 0 8px">For ${data.servings} servings:</h5><div class="scaled-ingredients-grid">${items}${basics}</div>${hrText}<div style="margin-top:12px;display:flex;gap:8px"><button class="btn" id="readIngredientsBtn">Read Ingredients</button><button class="btn alt" id="readyToCookBtn">Ready to Cook?</button></div></div>`;
    qs('#scaledIngredients').innerHTML = scaledHtml;
    if (!state.voiceMode.ctx) state.voiceMode.ctx = {};
    state.voiceMode.ctx.servings = data.servings;

    // Attach button listeners
    on(qs('#readIngredientsBtn'), 'click', () => readScaledIngredients(data.servings));
    on(qs('#readyToCookBtn'), 'click', confirmAndStartCooking);

    // Attach ingredient edit listeners
    qsa('.ingredient-qty-input, .ingredient-unit-input').forEach(input => {
      input.addEventListener('change', () => {
        state.ingredientsManuallyEdited = true;
      });
    });

    // Automatically read ingredients when scaled via voice
    if (state.voiceMode.active) {
      await readScaledIngredients(data.servings);
    }

    // scroll into view so user sees it
    const el = qs('#scaledIngredients'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) { console.error('Scale fetch error', e); alert('Failed to scale ingredients'); }
}

// Read scaled ingredients aloud
async function readScaledIngredients(servings) {
  try {
    const items = [];
    qsa('.scaled-ingredient-card').forEach(card => {
      const name = card.querySelector('strong')?.textContent || '';
      const qtyInput = card.querySelector('.ingredient-qty-input');
      const unitInput = card.querySelector('.ingredient-unit-input');
      const qty = qtyInput?.value || '';
      const unit = unitInput?.value || '';
      if (qty || unit) {
        items.push(`${qty} ${unit} ${name}`.trim());
      } else {
        items.push(name);
      }
    });

    const ingredientsList = items.join(', ');
    const text = `For ${servings} servings, you need: ${ingredientsList}`;
    await speakText(text);

    // Load and show substitution UI
    if (state.selectedRecipe) {
      await loadSubstitutions(state.selectedRecipe);

    }

    // Ask if ready to proceed
    await speakText("You can adjust any quantities if needed. When ready, say or click 'ready to cook' to begin.");
    // Mark state so voice handler accepts the next 'start/ready' response
    state.waitingForStepsReadout = true;
    setVoiceStatus('Waiting to start...');
  } catch (e) {
    console.error('Read ingredients error', e);
  }
}

// Confirm and start cooking
async function confirmAndStartCooking() {
  if (!state.selectedRecipe) return;

  // Collect manually edited ingredients
  const updatedIngredients = [];
  qsa('.scaled-ingredient-card').forEach((card, idx) => {
    const name = card.querySelector('strong')?.textContent || '';
    const qtyInput = card.querySelector('.ingredient-qty-input');
    const unitInput = card.querySelector('.ingredient-unit-input');
    updatedIngredients.push({
      idx,
      name,
      qty: qtyInput?.value || '',
      unit: unitInput?.value || ''
    });
  });

  const servings = parseInt(qs('#servings')?.value || '2', 10);

  // If manually edited, ask for confirmation via voice
  if (state.ingredientsManuallyEdited && state.voiceMode.active) {
    await speakText("I've updated the ingredients. Are you ready to start cooking? Say yes to confirm.");
    state.voiceMode.waitingForCookingConfirmation = true;
    return;
  }

  // Start step-by-step cooking immediately with substitutions applied
  await startCooking(servings, updatedIngredients);
}



// Start cooking from step 1 - Step-by-step reading begins here
async function startCooking(servings, updatedIngredients) {
  if (!state.selectedRecipe) return;

  const recipeId = state.selectedRecipe.id || '';

  // Move to cooking phase
  if (!state.voiceMode.ctx) state.voiceMode.ctx = {};
  state.voiceMode.ctx.phase = 'cooking';
  state.voiceMode.ctx.servings = servings;
  state.voiceMode.ctx.current_step = 0;
  state.ingredientsManuallyEdited = false;
  state.voiceMode.waitingForCookingConfirmation = false;
  state.voiceMode.waitingForSubstitutionConfirmation = false;

  // Highlight first step
  qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === 0));

  try {
    // Sync cooking start to backend
    const res = await fetch(`${API}/api/coach`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ recipeId, command: 'init', user: state.currentUser?.email || '' })
    });
    const data = await res.json();
    if (res.ok) {
      let stepText = data.stepText || (state.selectedRecipe?.steps?.[0]) || '';

      // Apply substitutions to current step
      for (const [original, substitute] of Object.entries(state.appliedSubstitutions || {})) {
        const regex = new RegExp(`\\b${original}\\b`, 'gi');
        stepText = stepText.replace(regex, substitute);
      }

      if (state.voiceMode.active) {
        // Read ONLY the first step with substitutions applied
        await speakText(`Step 1 of ${data.totalSteps}. ${stepText}`);
        await speakText("When you have finished this step, please say 'done'.");
        state.voiceMode.waitingForConfirmation = true;
        setVoiceStatus('Waiting for confirmation...');
      }
    }
  } catch (e) {
    console.error('Start cooking error', e);
  }
}

let recognition;
function startCommandRecognition() {
  try {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SR();
    recognition.lang = 'en-IN';
    recognition.continuous = true;
    // allow interim results to improve recognition of short utterances
    recognition.interimResults = true;
    recognition.maxAlternatives = 5;
    // mark recognition as active so speakText knows whether to resume it after speaking
    state.voiceMode.recognitionActive = true;

    recognition.onresult = async (event) => {
      // Combine results into a single transcript for this event
      let combined = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res[0] && res[0].transcript ? res[0].transcript.trim() : '';
        combined = combined ? `${combined} ${alt}`.trim() : alt;
        if (res.isFinal) {
          // final result: handle full phrase
          if (combined) {
            console.debug('STT final transcript:', combined);

            // Check what phase we're in
            const phase = state.voiceMode.ctx?.phase;
            console.log('Current phase:', phase);

            // For servings, ingredients_check, cooking, and feedback phases - use backend processing
            if (phase && ['servings', 'ingredients_check', 'cooking', 'feedback', 'spice_feedback'].includes(phase)) {
              console.log('Using backend chat for phase:', phase);
              await handleBackendVoiceChat(combined);
            } else {
              // For other phases or intents, use frontend handler
              console.log('Using frontend handler for:', combined);
              await handleVoiceCommand(combined);
            }
          }
          combined = '';
        } else {
          // interim: log for debugging (don't act yet)
          console.debug('STT interim transcript:', alt);
        }
      }
    };

    recognition.onerror = (e) => { console.error('Speech error', e.error || e); setVoiceStatus('Speech error'); };
    recognition.onend = () => {
      // auto-restart only if recognition was intended to stay active (prevents restarting while TTS is playing)
      if (state.voiceMode.active && state.voiceMode.recognitionActive) {
        try { recognition.start(); } catch (err) { console.error('Recognition restart failed', err); }
      }
    };
    recognition.start();
  } catch (e) {
    console.error('Web Speech start error', e);
    state.voiceMode.recognitionActive = false;
    captureAndSendTurn();
  }
}
function stopCommandRecognition() { try { state.voiceMode.recognitionActive = false; recognition && recognition.stop(); } catch {} }

// Handle backend voice chat for phase-driven interactions (servings, ingredients, cooking, feedback)
async function handleBackendVoiceChat(userText) {
  if (!state.voiceMode.active) {
    console.log('Voice mode not active, ignoring backend chat');
    return;
  }

  const recipeId = state.selectedRecipe?.id || state.voiceMode?.currentRecipeId || '';
  console.log('=== Backend Voice Chat ===');
  console.log('Recipe ID:', recipeId);
  console.log('Current phase:', state.voiceMode.ctx?.phase);
  console.log('User text:', userText);
  console.log('Current context:', state.voiceMode.ctx);

  try {
    const res = await fetch(`${API}/api/voice/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipeId,
        turn: userText,
        context: state.voiceMode.ctx || {},
        user: state.currentUser?.email || ''
      })
    });

    if (!res.ok) {
      console.error('Backend response not ok:', res.status);
      return;
    }

    const data = await res.json();
    console.log('Backend response received:');
    console.log('  New phase:', data.context?.phase);
    console.log('  Servings:', data.context?.servings);
    console.log('  Reply:', data.reply);
    console.log('  Full context:', data.context);

    // Update context with backend response
    updateVoiceCtx(data.context || {});
    console.log('Voice context updated to:', state.voiceMode.ctx);

    // Render scaled ingredients if they were returned from backend (voice servings selection)
    if (data.context?.scaled_ingredients && data.context?.scaled_ingredients.length > 0) {
      const servings = data.context.servings;
      const scaledIng = data.context.scaled_ingredients;

      // Render scaled ingredients like applyServingsValue does
      const items = scaledIng.map((ing, idx) => {
        return `<div class="scaled-ingredient-card" data-idx="${idx}" data-type="ingredient"><div class="ingredient-quantity"><input type="text" class="ingredient-qty-input" value="${escapeHtml(String(ing.qty))}" placeholder="qty"/> <input type="text" class="ingredient-unit-input" value="${escapeHtml(ing.unit||'')}" placeholder="unit" style="width:70px"/></div><div class="ingredient-name"><strong>${escapeHtml(ing.name)}</strong></div></div>`;
      }).join('');

      const scaledHtml = `<div style="margin-top:8px"><h5 style="margin:0 0 8px">For ${servings} servings:</h5><div class="scaled-ingredients-grid">${items}</div><div style="margin-top:12px;display:flex;gap:8px"><button class="btn" id="readIngredientsBtn">Read Ingredients</button><button class="btn alt" id="readyToCookBtn">Ready to Cook?</button></div></div>`;
      qs('#scaledIngredients').innerHTML = scaledHtml;

      // Attach listeners
      on(qs('#readIngredientsBtn'), 'click', () => readScaledIngredients(servings));
      on(qs('#readyToCookBtn'), 'click', confirmAndStartCooking);

      // Attach ingredient edit listeners
      qsa('.ingredient-qty-input, .ingredient-unit-input').forEach(input => {
        input.addEventListener('change', () => {
          state.ingredientsManuallyEdited = true;
        });
      });

      // Update state with scaled ingredients
      state.scaledIngredients = scaledIng;

      // Scroll into view
      const el = qs('#scaledIngredients');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // Handle the reply
    if (data.reply) {
      let reply = data.reply;
      // Extract only first step if in cooking phase with multiple steps
      if (state.voiceMode.ctx?.phase === 'cooking' && isMultiStep(reply)) {
        reply = extractFirstStep(reply);
      }
      await speakText(reply);

      // Set waiting flag if expecting confirmation
      if (state.voiceMode.ctx?.phase === 'cooking') {
        state.voiceMode.waitingForConfirmation = true;
        setVoiceStatus('Waiting for confirmation...');
      }
    }
  } catch (e) {
    console.error('Backend voice chat error:', e);
    await speakText('Sorry, I encountered an error. Please try again.');
  }
}

async function handleVoiceCommand(phraseRaw) {
  if (!state.voiceMode.active) return;
  // Check if voice mode is still active - if user clicked stop, return immediately
  if (!state.voiceMode.active) {
    console.log('Voice mode not active, ignoring command');
    return;
  }

  // normalize and improve recognition handling
  let phrase = (phraseRaw || '').toLowerCase();
  // helper: convert common number words to digits to handle 'four' and similar
  function normalizeNumberWords(s) {
    if (!s) return s;
    const map = { zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12 };
    // word boundary replace
    Object.keys(map).forEach(w => {
      const re = new RegExp('\\b' + w + '\\b', 'gi');
      s = s.replace(re, String(map[w]));
    });
    return s;
  }

  phrase = normalizeNumberWords(phrase);
  const recipeId = state.selectedRecipe?.id || state.voiceMode?.currentRecipeId || '';
  if (!recipeId) {
    console.warn('No recipe selected for voice command');
    return;
  }

  // Check if waiting for user to confirm ready to cook
  if (state.waitingForStepsReadout) {
    const isReadyToStart = /(start|ready|begin|let'?s cook|let's cook|go|yes)/.test(phrase);
    if (isReadyToStart) {
      state.waitingForStepsReadout = false;
      const servings = getCurrentServings();
      await startCooking(servings, []);
      return;
    } else {
      // User said something but didn't confirm start
      await speakText("Say 'start' or 'ready' when you're prepared to begin cooking.");
      return;
    }
  }


  // Check if waiting for cooking confirmation (after manual adjustments)
  if (state.voiceMode.waitingForCookingConfirmation) {
    const positive = /(yes|yeah|yup|let'?s cook|let's cook|start|ready|sure|go|confirm)/.test(phrase);
    const negative = /(not yet|later|wait|no)/.test(phrase);
    if (negative) {
      await speakText("Okay, adjust the ingredients as needed. Say 'ready to cook' when you are done.");
      setVoiceStatus('Waiting for confirmation...');
      return;
    }
    if (positive) {
      state.voiceMode.waitingForCookingConfirmation = false;
      await confirmAndStartCooking();
      return;
    }
  }

  // Quick detection: servings like "for 4 servings", "for three", or standalone number/word
  // This now matches both digit numbers and words (after normalizeNumberWords converted them)
  const servingsMatch = phrase.match(/(?:for\s+)?(\d{1,2})\s*(?:servings?|people|persons|guests)?/);
  if (servingsMatch) {
    const n = parseInt(servingsMatch[1], 10);
    if (!isNaN(n) && n >= 1 && n <= 10) {
      console.log('Detected serving size:', n);
      await applyServingsValue(n);
      // applyServingsValue will automatically read ingredients if in voice mode
      return;
    }
  }

  // Also try matching just a number at the beginning or after "for"
  const simpleNum = phrase.match(/^\s*(\d{1,2})\s*$|for\s+(\d{1,2})\s*$/);
  if (simpleNum) {
    const n = parseInt(simpleNum[1] || simpleNum[2], 10);
    if (!isNaN(n) && n >= 1 && n <= 10) {
      console.log('Detected serving size (simple match):', n);
      await applyServingsValue(n);
      return;
    }
  }

  // Better intent parsing to handle longer sentences and variations
  function parseIntent(p) {
    const out = { intent: null, ingredient: null };
    if (/\b(start|begin|ready|cook)\b/.test(p) && /cook|ready/.test(p)) { out.intent = 'ready_to_cook'; return out; }
    if (/\b(start|begin)\b/.test(p)) { out.intent = 'start'; return out; }
    if (/(\bnext\b|\bcontinue\b|\bproceed\b)/.test(p)) { out.intent = 'next'; return out; }
    if (/(\b(previous|prev|go back|back)\b)/.test(p)) { out.intent = 'previous'; return out; }
    if (/(\b(repeat|say that again|again|replay|can you repeat)\b)/.test(p)) { out.intent = 'repeat'; return out; }
    if (/(\b(done|finished|completed|i finished)\b)/.test(p)) { out.intent = 'done'; return out; }
    if (/(read (the )?ingredients|list ingredients|what do i need)/.test(p)) { out.intent = 'read_ingredients'; return out; }
    // how much anywhere: capture next words up to punctuation or keywords
    const hm = p.match(/how much(?: of)?\s+([a-z\s]+?)(?:\?|\.|$| for| should| is| do| please)/);
    if (hm && hm[1]) { out.intent = 'how_much'; out.ingredient = hm[1].trim(); return out; }
    const hm2 = p.match(/how much(?: of)?\s+([a-z\s]+)$/);
    if (hm2 && hm2[1]) { out.intent = 'how_much'; out.ingredient = hm2[1].trim(); return out; }
    return out;
  }

  const parsed = parseIntent(phrase);
  const isNext = parsed.intent === 'next';
  const isPrev = parsed.intent === 'previous';
  const isRepeat = parsed.intent === 'repeat';
  const isDone = parsed.intent === 'done';
  const isReadIngredients = parsed.intent === 'read_ingredients';
  const isReadyToCook = parsed.intent === 'ready_to_cook';
  const mHowMuch = parsed.intent === 'how_much' ? [null, parsed.ingredient] : null;

  // Helper: build a spoken ingredients list including quantities
  function buildIngredientsText(recipe, servings) {
    if (!recipe) return '';
    const ings = recipe.ingredients || [];
    if (!ings.length) return 'No ingredients found for this recipe.';
    const parts = ings.map(i => {
      const name = i.name || '';
      const qty = (i.qty === undefined || i.qty === null || i.qty === '') ? '' : i.qty;
      const unit = i.unit || '';
      if (qty === '') return `${name}`;
      return `${qty} ${unit} ${name}`.trim();
    });
    return `For ${servings} servings: ` + parts.join(', ');
  }

  // Extract only the first step from a multi-step reply that may include multiple 'Step', numbered or bullet markers
  function extractFirstStep(reply) {
    if (!reply || typeof reply !== 'string') return reply || '';
    const text = reply.trim();
    // Patterns that indicate step boundaries
    const markers = [];
    // find 'Step N' occurrences
    const stepRegex = /\bStep\s*\d+\b/ig;
    let m;
    while ((m = stepRegex.exec(text)) !== null) markers.push(m.index);
    // find numbered list like '1.' at line starts or after newlines
    const numRegex = /(^|\n)\s*\d+\./g;
    while ((m = numRegex.exec(text)) !== null) markers.push(m.index + (m[1] ? m[1].length : 0));
    // find newline-separated bullet markers (lines starting with '- ')
    const bulletRegex = /(^|\n)\s*-\s+/g;
    while ((m = bulletRegex.exec(text)) !== null) markers.push(m.index + (m[1] ? m[1].length : 0));

    // sort unique marker positions
    const uniq = Array.from(new Set(markers)).sort((a,b)=>a-b);
    if (uniq.length <= 1) {
      // not multi-step by these heuristics
      return text;
    }
    // take text from start to just before second marker
    const cutPos = uniq[1];
    // ensure we include the first marker's label (e.g., 'Step 1')
    const firstMarkerPos = uniq[0];
    const firstSegment = text.substring(firstMarkerPos, cutPos).trim();
    // if firstSegment is empty, fallback to text up to cutPos
    if (!firstSegment) return text.substring(0, cutPos).trim();
    return firstSegment;
  }

  function isMultiStep(reply) {
    if (!reply || typeof reply !== 'string') return false;
    const checks = ['\nStep ', ' Step\d', '\n\d+\.', '\n- '];
    let count = 0;
    try {
      if ((reply.match(/\bStep\s*\d+\b/g)||[]).length > 1) return true;
      if ((reply.match(/(^|\n)\s*\d+\./g)||[]).length > 1) return true;
      if ((reply.match(/(^|\n)\s*-\s+/g)||[]).length > 1) return true;
    } catch (e) { return false; }
    return false;
  }

  try {
    // If we're waiting for initial 'start cooking' confirmation, accept 'start'/'yes' to begin
    if (state.voiceMode.waitingForStartConfirmation) {
      const positive = /(yes|yeah|yup|let'?s cook|let's cook|start|ready|sure|go)/.test(phrase);
      const negative = /(not yet|later|wait|no)/.test(phrase);
      if (negative) {
        await speakText('Okay, say "yes" when you are ready to begin.');
        setVoiceStatus('Waiting to start...');
        return;
      }
      if (!positive) {
        // ignore other commands while waiting
        setVoiceStatus('Waiting to start...');
        return;
      }

      // user confirmed -- begin cooking flow by sending 'start' turn to backend
      state.voiceMode.waitingForStartConfirmation = false;
      setVoiceStatus('Starting...');
      try {
        // send the actual user confirmation phrase to backend (e.g., 'yes')
        const initRes = await fetch(`${API}/api/voice/chat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipeId, turn: phraseRaw, context: state.voiceMode.ctx || {}, user: state.currentUser?.email || '' })
        });
        const initData = await (async r => { try { return await r.json(); } catch(e){ return { reply: '' }; } })(initRes);
        state.voiceMode.ctx = initData.context || state.voiceMode.ctx;

        // Ask /api/coach for the authoritative current step and speak only that
        try {
          const coachRes = await fetch(`${API}/api/coach`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipeId, command: 'get', user: state.currentUser?.email || '' })
          });
          const coachData = await (async r=>{ try { return await r.json(); } catch { return null; } })(coachRes);
          if (coachRes.ok && coachData) {
            const idx = coachData.stepIndex || 0;
            qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
            const stepText = coachData.stepText || (state.selectedRecipe?.steps?.[idx]) || '';
            const total = coachData.totalSteps || (state.selectedRecipe?.steps?.length) || '';
            if (stepText) {
              await speakText(`Step ${idx + 1} of ${total}. ${stepText}`);
              await speakText("When you have finished this step, please say 'done'.");
              state.voiceMode.waitingForConfirmation = true;
              setVoiceStatus('Waiting for confirmation...');
              state.voiceMode.ctx.current_step = idx;
              return;
            }
          }
        } catch (e) { console.error('Coach get after start error', e); }

        // fallback: speak backend reply if coach failed
        if (initData.reply) await speakText(initData.reply);
      } catch (e) { console.error('Start confirm error', e); }
      setVoiceStatus('Listening...');
      return;
    }

    // If we're waiting for explicit confirmation, only accept 'done', 'repeat', or ingredient queries.
    if (state.voiceMode.waitingForConfirmation) {
      if (!isDone && !isRepeat && !isReadIngredients && !mHowMuch) {
        // ignore spurious commands until user confirms
        setVoiceStatus('Waiting for confirmation...');
        return;
      }
      // If user confirmed, clear the waiting flag so normal flow continues
      if (isDone) {
        state.voiceMode.waitingForConfirmation = false;
      }
    }

    if (isReadyToCook) {
      await confirmAndStartCooking();
      return;
    }

    if (isNext || isPrev || isRepeat) {
      const cmd = isNext ? 'next' : (isPrev ? 'previous' : 'repeat');
      const res = await fetch(`${API}/api/coach`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipeId, command: cmd, user: state.currentUser?.email || '' })
      });
      const data = await res.json();
      if (res.ok) {
        // highlight step
        const idx = data.stepIndex || 0;
        qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
        const reply = `Step ${idx + 1} of ${data.totalSteps}. ${data.stepText}`;
        // speak the step, then prompt the user to say 'done' when finished
        await speakText(reply);
        // short confirmation prompt
        await speakText("When you have finished this step, please say 'done'.");
        // set status and wait for user confirmation (recognition will be active for web speech)
        setVoiceStatus('Waiting for confirmation...');
        state.voiceMode.waitingForConfirmation = true;
        return;
      }
    }

    // If user says done/finished, advance to next step (confirmation)
    if (isDone) {
      try {
        // If we're in the cooking phase and have local step data, advance locally first to avoid skipping
        if (state.voiceMode.ctx?.phase === 'cooking' && state.selectedRecipe?.steps?.length) {
          const total = state.selectedRecipe.steps.length;
          let idx = state.voiceMode.ctx.current_step || 0;
          if (idx < total - 1) {
            idx = idx + 1;
            state.voiceMode.ctx.current_step = idx;
            qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
            let stepText = state.selectedRecipe.steps[idx] || '';
            // Apply substitutions to current step
            for (const [original, substitute] of Object.entries(state.appliedSubstitutions || {})) {
              const regex = new RegExp(`\\b${original}\\b`, 'gi');
              stepText = stepText.replace(regex, substitute);
            }
            await speakText(`Step ${idx + 1} of ${total}. ${stepText}`);
            await speakText("When you have finished this step, please say 'done'.");
            setVoiceStatus('Waiting for confirmation...');
            state.voiceMode.waitingForConfirmation = true;
          } else {
            // final step finished
            await speakText("You have completed all steps. Enjoy your meal.");
            state.voiceMode.waitingForConfirmation = false;
            state.voiceMode.active = false;
            setVoiceStatus('Idle');
          }

          // fire-and-forget backend sync to keep server state in sync
          fetch(`${API}/api/coach`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipeId, command: 'next', user: state.currentUser?.email || '' })
          }).catch(e => console.error('Confirmation sync error', e));

          return;
        }

        // Fallback: call backend to advance
        const res = await fetch(`${API}/api/coach`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipeId, command: 'next', user: state.currentUser?.email || '' })
        });
        const data = await res.json();
        if (res.ok) {
          const idx = data.stepIndex || 0;
          let stepText = data.stepText || '';
          // Apply substitutions to current step
          for (const [original, substitute] of Object.entries(state.appliedSubstitutions || {})) {
            const regex = new RegExp(`\\b${original}\\b`, 'gi');
            stepText = stepText.replace(regex, substitute);
          }
          qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
          const reply = `Step ${idx + 1} of ${data.totalSteps}. ${stepText}`;
          await speakText(reply);
          await speakText("When you have finished this step, please say 'done'.");
          setVoiceStatus('Waiting for confirmation...');
          state.voiceMode.waitingForConfirmation = true;
          return;
        }
      } catch (e) { console.error('Confirmation next error', e); }
    }

    if (isReadIngredients) {
      const servings = getCurrentServings();
      // Prefer building the text locally (includes quantities) if we have the recipe in state
      let text = '';
      try {
        const recipe = state.selectedRecipe || state.adminDishes.find(d => d.id === recipeId) || null;
        if (recipe && recipe.ingredients && recipe.ingredients.length) {
          // if user is signed in, ask backend so preferences are applied
          if (state.currentUser?.email) {
            const res = await fetch(`${API}/api/voice/read-ingredients`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ recipeId, servings, user: state.currentUser.email })
            });
            const data = await res.json(); if (res.ok) text = data.text || '';
          } else {
            text = buildIngredientsText(recipe, servings);
          }
        } else {
          const res = await fetch(`${API}/api/voice/read-ingredients`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipeId, servings, user: state.currentUser?.email || '' })
          });
          const data = await res.json();
          if (res.ok) text = data.text || '';
        }
      } catch (e) { console.error('Read ingredients error', e); }

      if (text) {
        await speakText(text);
        setVoiceStatus('Waiting for confirmation...');
        state.voiceMode.waitingForConfirmation = true;
        return;
      }
    }

    if (mHowMuch && mHowMuch[1]) {
      const ingredient = mHowMuch[1].trim();
      const servings = getCurrentServings();
      const res = await fetch(`${API}/api/voice/how-much`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipeId, ingredient, servings, user: state.currentUser?.email || '' })
      });
      const data = await res.json();
      if (res.ok) {
        await speakText(data.text || '');
        // remain in same step, do not auto-advance
        if (state.voiceMode.waitingForConfirmation) setVoiceStatus('Waiting for confirmation...'); else setVoiceStatus('Listening...');
        return;
      }
    }

    // Fallback: send to chat intent handler
    const chatRes = await fetch(`${API}/api/voice/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipeId, turn: phraseRaw, context: state.voiceMode.ctx || {}, user: state.currentUser?.email || '' })
    });
    const chatData = await (async res => {
      try { return await res.json(); } catch (e) { try { const t = await res.text(); return { reply: t }; } catch { return { reply: '' }; } }
    })(chatRes);
    if (chatRes.ok) {
      updateVoiceCtx(chatData.context || {});

      if (state.voiceMode.ctx?.phase === 'cooking') {
        // When in cooking phase, fetch authoritative step from /api/coach to avoid multi-step replies
        try {
          const coachRes = await fetch(`${API}/api/coach`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipeId, command: 'get', user: state.currentUser?.email || '' })
          });
          const coachData = await (async r => { try { return await r.json(); } catch { return null; } })(coachRes);
          if (coachRes.ok && coachData) {
            const idx = coachData.stepIndex || 0;
            qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
            const stepText = coachData.stepText || (state.selectedRecipe?.steps?.[idx]) || '';
            const total = coachData.totalSteps || (state.selectedRecipe?.steps?.length) || '';
            if (stepText) {
              await speakText(`Step ${idx + 1} of ${total}. ${stepText}`);
              await speakText("When you have finished this step, please say 'done'.");
              state.voiceMode.waitingForConfirmation = true;
              state.voiceMode.ctx.current_step = idx;
              return;
            }
          }
        } catch (e) { console.error('coach get error', e); }
        // fallback to chat reply if coach failed
        await speakText(chatData.reply || '');
      } else {
        await speakText(chatData.reply || '');
      }
    } else {
      console.error('Chat endpoint error', chatRes.status, chatData);
      if (chatData && chatData.reply) await speakText(chatData.reply);
    }
  } catch (e) {
    console.error('Command handle error', e);
  }
}

// Advance step locally and speak next step (reusable by voice 'done' and Done buttons)
async function advanceStepLocal(recipeId) {
  try {
    if (!state.selectedRecipe || !state.selectedRecipe.steps) return;
    const total = state.selectedRecipe.steps.length;
    let idx = state.voiceMode.ctx?.current_step || 0;
    if (idx < total - 1) {
      idx = idx + 1;
      if (!state.voiceMode.ctx) state.voiceMode.ctx = {};
      state.voiceMode.ctx.current_step = idx;
      qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
      let stepText = state.selectedRecipe.steps[idx] || '';
      // Apply substitutions to current step
      for (const [original, substitute] of Object.entries(state.appliedSubstitutions || {})) {
        const regex = new RegExp(`\\b${original}\\b`, 'gi');
        stepText = stepText.replace(regex, substitute);
      }
      await speakText(`Step ${idx + 1} of ${total}. ${stepText}`);
      await speakText("When you have finished this step, please say 'done'.");
      setVoiceStatus('Waiting for confirmation...');
      state.voiceMode.waitingForConfirmation = true;
    } else {
      await speakText("You have completed all steps. Enjoy your meal.");
      state.voiceMode.waitingForConfirmation = false;
      state.voiceMode.active = false;
      setVoiceStatus('Idle');
    }

    // sync to backend without awaiting
    fetch(`${API}/api/coach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipeId, command: 'next', user: state.currentUser?.email || '' }) }).catch(e => console.error('Confirmation sync error', e));
  } catch (e) { console.error('advanceStepLocal error', e); }
}

async function speakText(text) {
  if (!text) return;
  // prevent reading multiple steps in one go: if text contains several 'Step N' markers, trim to first
  try {
    if (isMultiStep(text)) {
      text = extractFirstStep(text);
      console.debug('speakText trimmed to first step');
    }
  } catch (e) { /* ignore */ }

  const prevRecognitionActive = !!state.voiceMode.recognitionActive;
  try {
    setVoiceStatus('Speaking...');
    // stop recognition while speaking to avoid S2T picking up TTS audio
    try { stopCommandRecognition(); } catch {}
    // stop any active media recorder (recorder fallback)
    try { if (state.voiceMode.mediaRecorder && state.voiceMode.mediaRecorder.state !== 'inactive') state.voiceMode.mediaRecorder.stop(); } catch (e) { console.error('Failed to stop mediaRecorder before TTS', e); }

    let audioPlayed = false;
    // Try server TTS first with fallback
    try {
      const ttsRes = await fetch(`${API}/api/voice/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      if (ttsRes.ok) {
        const audioBuf = await ttsRes.arrayBuffer();
        const ablob = new Blob([audioBuf], { type: 'audio/mpeg' });
        const url = URL.createObjectURL(ablob);

        // stop any existing audio
        try {
          if (state.voiceMode.currentAudio) {
            try { state.voiceMode.currentAudio.pause(); } catch {}
            try { URL.revokeObjectURL(state.voiceMode.currentAudio.src); } catch {}
            state.voiceMode.currentAudio = null;
          }
        } catch (e) {}

        const audio = new Audio(url);
        state.voiceMode.currentAudio = audio;
        audio.preload = 'auto';

        await new Promise((resolve) => {
          const cleanup = () => {
            try { URL.revokeObjectURL(url); } catch {}
            state.voiceMode.currentAudio = null;
            resolve();
          };
          audio.addEventListener('ended', cleanup, { once: true });
          audio.addEventListener('error', cleanup, { once: true });
          audio.play().catch(err => {
            console.error('Audio play blocked, will try browser speech:', err);
            cleanup();
          });
        });
        audioPlayed = true;
        console.debug('TTS via server succeeded');
      } else {
        console.warn('Server TTS returned status:', ttsRes.status);
      }
    } catch (e) {
      console.error('Server TTS failed:', e);
    }

    // Fallback to browser's speechSynthesis if server TTS didn't work
    if (!audioPlayed && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 0.95;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;
        utterance.lang = 'en-IN';

        await new Promise((resolve) => {
          utterance.onend = resolve;
          utterance.onerror = (e) => {
            console.error('Browser speech synthesis error:', e);
            resolve();
          };
          window.speechSynthesis.speak(utterance);
        });
        console.debug('TTS via browser speechSynthesis succeeded');
      } catch (e) {
        console.error('Browser speech synthesis failed:', e);
        setVoiceStatus('Voice output unavailable');
      }
    }
  } catch (e) {
    console.error('speakText error', e);
  } finally {
    setVoiceStatus('Listening...');
    // resume recognition only if it was active before speaking and voice mode is still active
    if (prevRecognitionActive && state.voiceMode.active) {
      try { startCommandRecognition(); } catch (e) { console.error('Failed to restart recognition', e); }
    }
  }
}

function showVoiceFeedback() {
  const overlay = qs('#voiceFeedbackOverlay');
  if (overlay) {
    overlay.classList.remove('hidden');
    overlay.style.display='flex';
  }
}

function hideVoiceFeedback() {
  const overlay = qs('#voiceFeedbackOverlay');
  if (overlay) {
    overlay.classList.add('hidden');
    overlay.style.display='none';
  }
}

function attachFeedbackListeners() {
  qsa('.btn-feedback').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const feedbackType = e.target.dataset.feedback;
      simulateFeedbackVoice(feedbackType);
    });
  });
}

function simulateFeedbackVoice(feedbackType) {
  qsa('.btn-feedback').forEach(b => b.classList.remove('selected'));
  qsa(`[data-feedback="${feedbackType}"]`).forEach(b => b.classList.add('selected'));

  let feedbackText = '';
  if (feedbackType === 'salt-less') feedbackText = 'too salty';
  else if (feedbackType === 'salt-perfect') feedbackText = 'perfect';
  else if (feedbackType === 'salt-more') feedbackText = 'needs salt';
  else if (feedbackType === 'spice-less') feedbackText = 'too spicy';
  else if (feedbackType === 'spice-perfect') feedbackText = 'perfect';
  else if (feedbackType === 'spice-more') feedbackText = 'more spice';

  setTimeout(() => {
    state.voiceMode.ctx.userFeedback = feedbackText;
    captureAndSendTurn(state.voiceMode.currentRecipeId, feedbackText);
    hideVoiceFeedback();
  }, 300);
}

async function captureAndSendTurn(recipeId) {
  if (!state.voiceMode.active) return;

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg; codecs=opus';
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: mime });
  state.voiceMode.mediaRecorder = rec;

  rec.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  rec.onerror = (e) => { console.error('MediaRecorder error:', e.error || e); setVoiceStatus('Mic error'); };
  rec.onstart = () => setVoiceStatus('Listening...');

  rec.onstop = async () => {
    try {
      const blob = new Blob(chunks, { type: mime });
      const form = new FormData();
      form.append('audio', blob, mime.includes('webm') ? 'input.webm' : 'input.ogg');

      // STT
      setVoiceStatus('Transcribing...');
      let transcript = '';
      try {
        const sttRes = await fetch(`${API}/api/voice/stt`, { method:'POST', body: form });
        if (!sttRes.ok) {
          console.error('STT HTTP error', sttRes.status, await sttRes.text());
        } else {
          const sttData = await sttRes.json();
          transcript = (sttData.text || '').trim();
        }
      } catch (err) { console.error('STT error', err); }

      // If no transcript, keep listening unless we're waiting for explicit confirmation
      if (!transcript) {
        if (state.voiceMode.waitingForConfirmation) {
          setVoiceStatus('Waiting for confirmation...');
          return;
        }
        setVoiceStatus('Listening...');
        if (state.voiceMode.active) captureAndSendTurn(recipeId);
        return;
      }

      // Optional dish quick-detect
      if (!recipeId) {
        try {
          const quick = await fetch(`${API}/api/voice`, {
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ text: transcript })
          });
          const quickData = await quick.json();
          if (quick.ok && quickData.recipe?.id) {
            if (!state.selectedRecipe || state.selectedRecipe.id !== quickData.recipe.id) {
              const rr = await (await fetch(`${API}/api/recipes/${quickData.recipe.id}`)).json();
              state.selectedRecipe = rr; renderRecipeDetail(rr);
            }
          }
        } catch {}
      }

      // Chat
      let replyText = '';
      try {
        const chatPayload = {
          recipeId: recipeId || state.selectedRecipe?.id || '',
          turn: transcript,
          context: state.voiceMode.ctx || {},
          user: state.currentUser?.email || ''
        };
        const chatRes = await fetch(`${API}/api/voice/chat`, {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify(chatPayload)
        });
        const chatData = await (async r=>{ try { return await r.json(); } catch { return { reply: '' }; } })(chatRes);
        updateVoiceCtx(chatData.context || {});

        // If we're in cooking phase, DO NOT speak chatData.reply directly (it may contain many steps).
        if (state.voiceMode.ctx?.phase === 'cooking') {
          try {
            const coachRes = await fetch(`${API}/api/coach`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ recipeId: recipeId || state.selectedRecipe?.id || '', command: 'get', user: state.currentUser?.email || '' })
            });
            const coachData = await (async r=>{ try { return await r.json(); } catch { return null; } })(coachRes);
            if (coachRes.ok && coachData) {
              replyText = coachData.stepText || chatData.reply || '';
              const idx = coachData.stepIndex || 0; qsa('.step').forEach((el, i) => el.classList.toggle('active-step', i === idx));
            } else {
              // fallback: trim chat reply to first step if multi
              replyText = (chatData.reply && isMultiStep(chatData.reply)) ? extractFirstStep(chatData.reply) : (chatData.reply || '');
            }
          } catch (e) {
            console.error('Coach fetch failed', e);
            replyText = (chatData.reply && isMultiStep(chatData.reply)) ? extractFirstStep(chatData.reply) : (chatData.reply || '');
          }
        } else {
          replyText = chatData.reply || '';
        }

        if (state.voiceMode.ctx?.phase === 'feedback') {
          showVoiceFeedback();
          attachFeedbackListeners();
        }
      } catch (err) { console.error('Chat error', err); replyText = 'There was a problem understanding the request.'; }

      // TTS
      if (replyText) {
        setVoiceStatus('Speaking...');
        try {
          // centralize playback and sequencing through speakText which ensures recognition is paused during TTS
          const toSpeak = (state.voiceMode.ctx?.phase === 'cooking' && isMultiStep(replyText)) ? extractFirstStep(replyText) : replyText;
          await speakText(toSpeak);
        } catch (err) {
          console.error('TTS playback error', err);
          setVoiceStatus('TTS error');
        }
      }

      // For recorder-based fallback, do not auto-restart capture. Wait for explicit user confirmation.
      if (supportsWebSpeech()) {
        // web speech will have restarted inside speakText if it was active; mark waiting state
        state.voiceMode.waitingForConfirmation = true;
        setVoiceStatus('Waiting for confirmation...');
      } else {
        // stop loop and wait for user to trigger next capture (prevents continuous automatic recordings)
        state.voiceMode.waitingForConfirmation = true;
        setVoiceStatus('Waiting for confirmation...');
      }
    } finally {
      try { stream.getTracks().forEach(t => t.stop()); } catch {}
    }
  };

  rec.start();
  setTimeout(() => {
    if (rec.state !== 'inactive') {
      try { rec.stop(); } catch (e) { console.error('stop failed', e); }
    }
  }, 4000);
}

// Admin functions
function renderAdmin() {
  const adminDishesDiv = qs('#adminDishesList');
  if (!adminDishesDiv) return;

  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) {
    adminDishesDiv.innerHTML = '<div class="muted">Admin access only. Please login as admin.</div>';
    return;
  }

  on(qs('#adminSearchBtn'), 'click', adminSearchCSV);
  on(qs('#adminUploadBtn'), 'click', adminUploadDish);
  on(qs('#adminGenerateBtn'), 'click', adminGenerateWithGemini);
  on(qs('#adminApproveBtn'), 'click', adminApproveGenerated);
  loadAdminDishes();
}

async function adminSearchCSV() {
  const dishName = (qs('#adminDishName')?.value || '').trim();
  if (!dishName) {
    alert('Enter a dish name to search');
    return;
  }

  const resultDiv = qs('#adminSearchResult');
  const previewBox = qs('#adminPreviewBox');
  const approveBtn = qs('#adminApproveBtn');
  const statusDiv = qs('#adminGeminiStatus');
  if (statusDiv) { statusDiv.textContent = ''; statusDiv.classList.remove('error','success'); }
  if (approveBtn) approveBtn.disabled = true;
  if (previewBox) { previewBox.classList.add('hidden'); previewBox.innerHTML = ''; }
  if (!resultDiv) return;

  resultDiv.classList.add('hidden');
  resultDiv.innerHTML = '<div class="muted">🔍 Searching with cook.py...</div>';
  resultDiv.classList.remove('hidden');

  try {
    const res = await fetch(`${API}/api/admin/recipes/search-cook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: dishName })
    });

    const data = await res.json();

    if (!res.ok || !data.found && !data.disambiguate) {
      resultDiv.innerHTML = `
        <div style="color: #dc2626;">
          ❌ No matches found for "${escapeHtml(dishName)}".
          <br><button class="btn alt" onclick="adminGenerateWithGemini()">Use Gemini instead</button>
        </div>
      `;
      return;
    }

    // If single exact match
    if (data.found && !data.disambiguate) {
      const recipe = data.options[0];
      state.adminPreview = { ...recipe, photo: '' };
      resultDiv.innerHTML = `
        <h5>✅ Found: ${escapeHtml(recipe.name)}</h5>
        <div style="color: #666; font-size: 0.9em; margin-bottom: 12px;">
          (Matched by cook.py AI search)
        </div>
        <div class="admin-result-item">
          <div class="admin-result-label">Ingredients:</div>
          <div class="admin-result-value">${escapeHtml(recipe.ingredients)}</div>
        </div>
        <div class="admin-result-item">
          <div class="admin-result-label">Instructions:</div>
          <div class="admin-result-value">${escapeHtml(recipe.instructions)}</div>
        </div>
        <div style="margin-top:8px">
          <button class="btn" id="adminAddToSiteBtn">Add to Site</button>
          <button class="btn alt" onclick="adminSearchCSV()">Search again</button>
        </div>
      `;
      on(qs('#adminAddToSiteBtn'), 'click', () => adminPublishCSV(recipe));
      return;
    }

    // Multiple close matches - show like CLI
    if (data.disambiguate && data.options && data.options.length > 0) {
      // Store options in state for later retrieval
      state.adminSearchOptions = data.options;

      let optionsHtml = `
        <h5>🔎 Multiple close matches — pick one:</h5>
        <div style="margin-top: 12px;">
      `;

      data.options.forEach((opt, idx) => {
        optionsHtml += `
          <div style="padding: 12px; margin-bottom: 8px; border: 1px solid #ddd; border-radius: 6px; cursor: pointer; background: #f9f9f9; transition: all 0.2s;"
               onmouseover="this.style.backgroundColor='#f0f0f0'; this.style.borderColor='#999';"
               onmouseout="this.style.backgroundColor='#f9f9f9'; this.style.borderColor='#ddd';"
               onclick="adminSelectRecipe(${idx})">
            <div style="font-weight: bold; margin-bottom: 4px;">
              ${idx + 1}. ${escapeHtml(opt.name)}
            </div>
            <div style="font-size: 0.85em; color: #666;">
              Score: ${(opt.score * 100).toFixed(1)}%
            </div>
          </div>
        `;
      });

      optionsHtml += `
        </div>
        <div style="margin-top: 16px; color: #666; font-size: 0.9em;">
          Or <button class="btn alt" onclick="adminGenerateWithGemini()">generate with Gemini</button> if none match
        </div>
      `;

      resultDiv.innerHTML = optionsHtml;
      return;
    }

  } catch (e) {
    console.error('Cook search error:', e);
    resultDiv.innerHTML = '<div style="color: #dc2626;">Error searching recipes: ' + escapeHtml(e.message) + '</div>';
  }
}

function adminSelectRecipe(idx) {
  // User picked a recipe from the options list
  if (!state.adminSearchOptions || idx < 0 || idx >= state.adminSearchOptions.length) {
    alert('Invalid selection');
    return;
  }

  const recipe = state.adminSearchOptions[idx];
  if (!recipe || !recipe.name) {
    alert('Invalid recipe');
    return;
  }

  state.adminPreview = { ...recipe, photo: '' };

  const resultDiv = qs('#adminSearchResult');
  if (!resultDiv) return;

  resultDiv.innerHTML = `
    <h5>✅ Selected: ${escapeHtml(recipe.name)}</h5>
    <div style="color: #666; font-size: 0.9em; margin-bottom: 12px;">
      (Match #${idx + 1} with ${(recipe.score * 100).toFixed(1)}% confidence)
    </div>
    <div class="admin-result-item">
      <div class="admin-result-label">Ingredients:</div>
      <div class="admin-result-value">${escapeHtml(recipe.ingredients)}</div>
    </div>
    <div class="admin-result-item">
      <div class="admin-result-label">Instructions:</div>
      <div class="admin-result-value">${escapeHtml(recipe.instructions)}</div>
    </div>
    <div style="margin-top:8px">
      <button class="btn" id="adminAddToSiteBtn">Add to Site</button>
      <button class="btn alt" onclick="adminSearchCSV()">Search again</button>
    </div>
  `;

  on(qs('#adminAddToSiteBtn'), 'click', () => adminPublishCSV(recipe));
}

async function adminUploadDish() {
  const dishName = (qs('#adminDishName')?.value || '').trim();
  const photoInput = qs('#adminDishPhoto');
  const statusDiv = qs('#adminUploadStatus');

  if (!statusDiv) return;

  if (!dishName) {
    statusDiv.textContent = '❌ Enter a dish name';
    statusDiv.classList.add('error');
    statusDiv.classList.remove('success');
    return;
  }

  if (!photoInput || !photoInput.files || !photoInput.files[0]) {
    statusDiv.textContent = '❌ Select a photo';
    statusDiv.classList.add('error');
    statusDiv.classList.remove('success');
    return;
  }

  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) {
    statusDiv.textContent = '❌ Admin access only';
    statusDiv.classList.add('error');
    statusDiv.classList.remove('success');
    return;
  }

  statusDiv.textContent = '⏳ Uploading...';
  statusDiv.classList.remove('error', 'success');

  try {
    const formData = new FormData();
    formData.append('name', dishName);
    formData.append('photo', photoInput.files[0]);

    const res = await fetch(`${API}/api/admin/dishes?admin=${encodeURIComponent(state.currentUser.email)}`, {
      method: 'POST',
      body: formData
    });

    const data = await res.json();

    if (!res.ok) {
      statusDiv.textContent = `❌ ${data.error || 'Upload failed'}`;
      statusDiv.classList.add('error');
      statusDiv.classList.remove('success');
      return;
    }

    statusDiv.textContent = `✓ Dish "${data.dish.name}" added successfully!`;
    statusDiv.classList.add('success');
    statusDiv.classList.remove('error');

    qs('#adminDishName').value = '';
    photoInput.value = '';
    qs('#adminSearchResult').classList.add('hidden');

    loadAdminDishes();
  } catch (e) {
    console.error('Upload error:', e);
    statusDiv.textContent = '❌ Upload error: ' + e.message;
    statusDiv.classList.add('error');
    statusDiv.classList.remove('success');
  }
}

async function adminPublishCSV(recipe) {
  const statusDiv = qs('#adminGeminiStatus');
  const photoInput = qs('#adminDishPhoto');
  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) { alert('Admin only'); return; }
  try {
    if (statusDiv) { statusDiv.textContent = '⏳ Adding to site...'; statusDiv.classList.remove('error','success'); }
    let res;
    if (photoInput && photoInput.files && photoInput.files[0]) {
      const formData = new FormData();
      formData.append('name', recipe.name);
      formData.append('photo', photoInput.files[0]);
      res = await fetch(`${API}/api/admin/dishes/publish?admin=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST', body: formData
      });
    } else {
      res = await fetch(`${API}/api/admin/dishes/publish?admin=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ name: recipe.name, photo: '' })
      });
    }
    const data = await res.json();
    if (!res.ok) {
      if (statusDiv) { statusDiv.textContent = `❌ ${data.error || 'Publish failed'}`; statusDiv.classList.add('error'); }
      return;
    }
    if (statusDiv) { statusDiv.textContent = '✓ Added to site'; statusDiv.classList.add('success'); }
    await loadAdminDishes();
    await loadRecipes();
    renderHome();
  } catch (e) {
    console.error('Publish error', e);
    if (statusDiv) { statusDiv.textContent = '❌ Error publishing'; statusDiv.classList.add('error'); }
  }
}

async function adminGenerateWithGemini() {
  const dishName = (qs('#adminDishName')?.value || '').trim();
  const statusDiv = qs('#adminGeminiStatus');
  const resultDiv = qs('#adminSearchResult');
  const previewBox = qs('#adminPreviewBox');

  if (!dishName) { alert('Enter dish name'); return; }
  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) { alert('Admin only'); return; }

  if (statusDiv) { statusDiv.textContent = '⏳ Generating with Gemini...'; statusDiv.classList.remove('error','success'); }

  try {
    const token = localStorage.getItem('token');
    const headers = {'Content-Type':'application/json'};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API}/api/admin/recipes/preview?admin=${encodeURIComponent(state.currentUser.email)}`, {
      method: 'POST', headers, body: JSON.stringify({ name: dishName })
    });
    const data = await res.json();
    if (!res.ok) {
      console.error('Gemini preview HTTP error', data);
      if (statusDiv) {
        const detail = data.detail || data.raw || '';
        statusDiv.textContent = `❌ ${data.error || 'Gemini failed'}${detail ? ': ' + (typeof detail === 'string' ? detail.slice(0,300) : JSON.stringify(detail).slice(0,300)) : ''}`;
        statusDiv.classList.add('error');
      }
      return;
    }

    const preview = data.preview || data.recipe;
    state.adminPreview = preview;

    if (resultDiv) {
      resultDiv.classList.remove('hidden');
      resultDiv.innerHTML = `
        <h5>${data.found ? '✓ Found' : '🔎 Preview' }: ${escapeHtml(preview.name)}</h5>
        <div class="admin-result-item">
          <div class="admin-result-label">Ingredients:</div>
          <div class="admin-result-value">${escapeHtml(preview.ingredients)}</div>
        </div>
        <div class="admin-result-item">
          <div class="admin-result-label">Instructions:</div>
          <div class="admin-result-value">${escapeHtml(preview.instructions)}</div>
        </div>
      `;
    }

    if (previewBox) {
      previewBox.classList.add('hidden');
    }

    const approveBtn = qs('#adminApproveBtn');
    if (approveBtn) approveBtn.disabled = false;
    if (statusDiv) { statusDiv.textContent = data.found ? 'Exact match found. You can approve to add to admin CSV.' : 'Review preview, then upload photo and approve to save.'; statusDiv.classList.add('success'); }
  } catch (e) {
    console.error('Gemini preview error', e);
    if (statusDiv) { statusDiv.textContent = '❌ Error generating preview'; statusDiv.classList.add('error'); }
  }
}

async function adminApproveGenerated() {
  const statusDiv = qs('#adminGeminiStatus');
  const preview = state.adminPreview;
  const photoInput = qs('#adminDishPhoto');
  if (!preview) { alert('Nothing to approve'); return; }
  if (!state.currentUser || state.currentUser.email !== ADMIN_EMAIL) { alert('Admin only'); return; }
  if (statusDiv) { statusDiv.textContent = '⏳ Saving...'; statusDiv.classList.remove('error','success'); }

  try {
    const token = localStorage.getItem('token');
    let res;
    if (photoInput && photoInput.files && photoInput.files[0]) {
      const formData = new FormData();
      formData.append('name', preview.name);
      formData.append('ingredients', preview.ingredients);
      formData.append('instructions', preview.instructions);
      formData.append('photo', photoInput.files[0]);
      const headers = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      res = await fetch(`${API}/api/admin/recipes/approve?admin=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST', headers, body: formData
      });
    } else {
      const headers = { 'Content-Type':'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      res = await fetch(`${API}/api/admin/recipes/approve?admin=${encodeURIComponent(state.currentUser.email)}`, {
        method: 'POST', headers, body: JSON.stringify({
          name: preview.name, ingredients: preview.ingredients, instructions: preview.instructions, photo: preview.photo || ''
        })
      });
    }

    const data = await res.json();
    if (!res.ok) {
      if (statusDiv) { statusDiv.textContent = `��� ${data.error || 'Save failed'}`; statusDiv.classList.add('error'); }
      return;
    }
    if (statusDiv) { statusDiv.textContent = '✓ Saved to admin CSV and recipes'; statusDiv.classList.add('success'); }
    // Clear preview
    const approveBtn = qs('#adminApproveBtn'); if (approveBtn) approveBtn.disabled = true;
    state.adminPreview = null;
    // refresh both admin dishes and recipes so it appears on main page
    await loadAdminDishes();
    await loadRecipes();
    renderHome();
  } catch (e) {
    console.error('Approve error', e);
    if (statusDiv) { statusDiv.textContent = '❌ Error saving'; statusDiv.classList.add('error'); }
  }
}


function updateAdminUI() {
  const loginBtn = qs('#loginBtn');
  const logoutBtn = qs('#logoutBtn');
  if (state.currentUser) {
    if (loginBtn) loginBtn.style.display = 'none';
    if (logoutBtn) logoutBtn.style.display = 'block';
  } else {
    if (loginBtn) loginBtn.style.display = 'block';
    if (logoutBtn) logoutBtn.style.display = 'none';
  }
}

// Utils / Modal
function escapeHtml(s){ if (!s && s!==0) return ''; return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\\"/g,'"').replace(/'/g,'&#39;'); }
function escapeHtmlAttr(s){ return escapeHtml(s); }
function showAuth(){ const o=qs('#authOverlay'); if(o){ o.style.display='flex'; o.classList.remove('hidden'); } }
function hideAuth(){ const o=qs('#authOverlay'); if(o){ o.style.display='none'; o.classList.add('hidden'); } }
function setupAuth(){
  on(qs('#loginBtn'), 'click', showAuth);
  on(qs('#logoutBtn'), 'click', logout);
  on(qs('#authClose'), 'click', hideAuth);
  setupAuthUI();
  restoreAuth();
}

function renderProfile(){
  const el = qs('#profileInfo');
  if (!el) return;
  if (!state.currentUser) {
    el.innerHTML = `<div class="muted">Not logged in. <button class="btn" onclick="showAuth()">Login / Register</button></div>`;
    return;
  }
  el.innerHTML = `<div><strong>Email:</strong> ${escapeHtml(state.currentUser.email)}</div><div style="margin-top:8px"><button class="btn alt" id="logoutBtnInline">Logout</button></div>`;
  const b = qs('#logoutBtnInline'); if (b) b.addEventListener('click', logout);
}
