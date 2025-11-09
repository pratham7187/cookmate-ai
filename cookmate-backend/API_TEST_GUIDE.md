# Removed - See SCALING_SYSTEM.md

This documentation has been superseded by the new dynamic scaling approach.

**Read**: `SCALING_SYSTEM.md` for current API and testing information.

## Quick Test

```bash
# Scale a recipe
curl -X POST http://localhost:5000/api/recipes/masala-dosa/scale \
  -H "Content-Type: application/json" \
  -d '{"servings": 4}'
```

See SCALING_SYSTEM.md for complete details.
