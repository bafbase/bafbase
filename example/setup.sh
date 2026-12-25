#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8090}"

echo "Seeding sample BafRecipes community data against ${BASE_URL}..."

python3 - "$BASE_URL" <<'PY'
import json, sys, urllib.request, urllib.error

base = sys.argv[1]

def req(method, path, body=None, token=""):
    headers = {}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    r = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw.decode()) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw.decode()) if raw else None
        except Exception:
            payload = raw.decode()
        return e.code, payload

# 1. Verify server and auto-loaded schema are ready
status, _ = req("GET", "/api/v1/c/recipes")
if status != 200:
    sys.exit(f"Could not access /api/v1/c/recipes at {base} (HTTP {status}). Start bafbase inside example/ (it auto-loads ./schema.json).")

# 2. Ensure two demo community cooks exist
def ensure_user(email, password, name, bio):
    code, res = req("POST", "/api/v1/auth/users/login", {"email": email, "password": password})
    if code == 200:
        return res["record"], res["access_token"]
    code, rec = req("POST", "/api/v1/auth/users/register", {
        "email": email, "password": password, "name": name, "bio": bio,
    })
    if code != 201:
        sys.exit(f"Failed registering {email}: {code} {rec}")
    _, res = req("POST", "/api/v1/auth/users/login", {"email": email, "password": password})
    print(f"Created user: {email} / {password}")
    return res["record"], res["access_token"]

ada, ada_tok = ensure_user("chef@recipes.local", "chefpassword123", "Chef Ada", "Weeknight skillet obsessive & sourdough tinkerer.")
marco, marco_tok = ensure_user("marco@recipes.local", "marcopassword123", "Marco Bellini", "Italian comfort food, slow sauces, and pastry.")

# 4. Seed rich community recipes + reviews + bookmarks if recipes is empty
_, rec_list = req("GET", "/api/v1/c/recipes")
if rec_list and rec_list.get("total_items", 0) == 0:
    recipes = [
        (ada_tok, {
            "title": "Spicy Garlic Chili Oil Noodles",
            "summary": "Silky 15-minute hand-pulled style noodles tossed in sizzling garlic chili oil, black vinegar, and scallions.",
            "cuisine": "Asian",
            "category": "dinner",
            "difficulty": "easy",
            "tags": ["quick", "vegan", "spicy", "one_pot"],
            "prep_mins": 5,
            "cook_mins": 10,
            "servings": 2,
            "calories": 510,
            "ingredients": [
                {"amount": 250, "unit": "g", "item": "wide wheat noodles", "note": "or ramen"},
                {"amount": 5, "unit": "cloves", "item": "garlic", "note": "finely minced"},
                {"amount": 4, "unit": "", "item": "scallions", "note": "whites & greens separated"},
                {"amount": 1.5, "unit": "tbsp", "item": "red chili flakes", "note": "or gochugaru"},
                {"amount": 2, "unit": "tbsp", "item": "soy sauce", "note": ""},
                {"amount": 1, "unit": "tbsp", "item": "Chinese black vinegar", "note": ""},
                {"amount": 3, "unit": "tbsp", "item": "neutral oil", "note": "for sizzling"},
                {"amount": 1, "unit": "tbsp", "item": "toasted sesame seeds", "note": ""},
            ],
            "steps": [
                {"text": "Bring a large pot of salted water to a boil and cook noodles until al dente, reserving 1/4 cup cooking water.", "timer_mins": 8},
                {"text": "In a heatproof bowl, pile the minced garlic, scallion whites, chili flakes, and sesame seeds.", "timer_mins": 0},
                {"text": "Heat neutral oil in a small saucepan until shimmering, then carefully pour over the aromatics to bloom.", "timer_mins": 2},
                {"text": "Whisk in soy sauce and black vinegar, then toss hot noodles with a splash of noodle water until glossy. Top with scallion greens.", "timer_mins": 0},
            ],
            "author": ada["id"],
        }),
        (marco_tok, {
            "title": "Creamy Tuscan Chicken",
            "summary": "Seared chicken in garlic Parmesan cream with sun-dried tomatoes and spinach.",
            "cuisine": "Italian",
            "category": "dinner",
            "difficulty": "easy",
            "tags": ["comfort", "one_pot", "gluten_free", "kid_friendly"],
            "prep_mins": 10,
            "cook_mins": 22,
            "servings": 4,
            "calories": 580,
            "ingredients": [
                {"amount": 4, "unit": "", "item": "boneless chicken breasts", "note": "pounded even"},
                {"amount": 1, "unit": "cup", "item": "heavy cream", "note": ""},
                {"amount": 0.5, "unit": "cup", "item": "chicken broth", "note": ""},
                {"amount": 0.75, "unit": "cup", "item": "freshly grated Parmesan", "note": ""},
                {"amount": 0.5, "unit": "cup", "item": "oil-packed sun-dried tomatoes", "note": "chopped"},
                {"amount": 3, "unit": "cups", "item": "baby spinach", "note": ""},
                {"amount": 4, "unit": "cloves", "item": "garlic", "note": "minced"},
                {"amount": 2, "unit": "tbsp", "item": "olive oil", "note": ""},
            ],
            "steps": [
                {"text": "Season chicken generously with salt, pepper, and Italian seasoning. Sear in olive oil over medium-high heat until golden and cooked through, then transfer to a plate.", "timer_mins": 12},
                {"text": "Lower heat to medium, sauté minced garlic and sun-dried tomatoes for 1 minute until fragrant.", "timer_mins": 1},
                {"text": "Pour in broth and heavy cream, scraping up browned bits. Simmer until slightly thickened.", "timer_mins": 5},
                {"text": "Stir in Parmesan and baby spinach until wilted. Return chicken and juices to the skillet and spoon sauce over top.", "timer_mins": 3},
            ],
            "author": marco["id"],
        }),
        (ada_tok, {
            "title": "Crispy Sheet-Pan Black Bean Tacos",
            "summary": "Baked corn tortillas stuffed with smoky spiced black beans, sweet corn, and melty Oaxaca cheese, served with lime crema.",
            "cuisine": "Mexican",
            "category": "dinner",
            "difficulty": "easy",
            "tags": ["quick", "vegetarian", "gluten_free", "kid_friendly"],
            "prep_mins": 10,
            "cook_mins": 16,
            "servings": 4,
            "calories": 440,
            "ingredients": [
                {"amount": 12, "unit": "", "item": "corn tortillas", "note": "warmed"},
                {"amount": 2, "unit": "cans", "item": "black beans", "note": "drained & rinsed"},
                {"amount": 1.5, "unit": "cups", "item": "shredded Oaxaca or Monterey Jack cheese", "note": ""},
                {"amount": 1, "unit": "tsp", "item": "smoked paprika", "note": ""},
                {"amount": 1, "unit": "tsp", "item": "ground cumin", "note": ""},
                {"amount": 2, "unit": "", "item": "limes", "note": "juiced + wedges"},
                {"amount": 0.5, "unit": "cup", "item": "fresh cilantro", "note": "chopped"},
            ],
            "steps": [
                {"text": "Preheat oven to 425°F (220°C) and brush a large sheet pan with olive oil.", "timer_mins": 0},
                {"text": "Lightly mash half the black beans with cumin, smoked paprika, lime juice, and salt.", "timer_mins": 0},
                {"text": "Fill each warmed tortilla with beans and cheese, fold in half, and brush tops with oil.", "timer_mins": 0},
                {"text": "Bake until deeply crisp and golden, flipping halfway through.", "timer_mins": 16},
            ],
            "author": ada["id"],
        }),
        (marco_tok, {
            "title": "Brown Butter Sea Salt Chocolate Chip Cookies",
            "summary": "Bakery-style cookies with caramelized edges, gooey centers, nutty browned butter, and puddles of dark chocolate.",
            "cuisine": "American",
            "category": "baking",
            "difficulty": "medium",
            "tags": ["vegetarian", "comfort", "kid_friendly"],
            "prep_mins": 20,
            "cook_mins": 11,
            "servings": 18,
            "calories": 245,
            "ingredients": [
                {"amount": 1, "unit": "cup", "item": "unsalted butter", "note": "2 sticks"},
                {"amount": 1, "unit": "cup", "item": "dark brown sugar", "note": "packed"},
                {"amount": 0.5, "unit": "cup", "item": "granulated sugar", "note": ""},
                {"amount": 2, "unit": "", "item": "large eggs", "note": "room temp"},
                {"amount": 2, "unit": "tsp", "item": "vanilla extract", "note": ""},
                {"amount": 2.25, "unit": "cups", "item": "all-purpose flour", "note": ""},
                {"amount": 1, "unit": "tsp", "item": "baking soda", "note": ""},
                {"amount": 250, "unit": "g", "item": "70% dark chocolate", "note": "roughly chopped"},
            ],
            "steps": [
                {"text": "Melt butter in a light-colored saucepan over medium heat, swirling until golden amber with toasted milk solids. Pour into a bowl to cool.", "timer_mins": 6},
                {"text": "Whisk brown sugar and granulated sugar into the cooled butter, then beat in eggs and vanilla until ribbony.", "timer_mins": 2},
                {"text": "Fold in flour, baking soda, and salt until just combined, then stir in chopped dark chocolate. Chill dough 30 minutes.", "timer_mins": 30},
                {"text": "Scoop onto parchment-lined trays and bake at 350°F (175°C) until edges are golden and centers look slightly underdone. Top with flaky sea salt.", "timer_mins": 11},
            ],
            "author": marco["id"],
        }),
        (ada_tok, {
            "title": "Mediterranean Lemon Orzo Chickpea Salad",
            "summary": "Bright, crisp meal-prep salad loaded with toasted orzo, roasted chickpeas, cucumber, feta, olives, and oregano vinaigrette.",
            "cuisine": "Mediterranean",
            "category": "soup_salad",
            "difficulty": "easy",
            "tags": ["healthy", "vegetarian", "quick"],
            "prep_mins": 12,
            "cook_mins": 9,
            "servings": 4,
            "calories": 390,
            "ingredients": [
                {"amount": 1.5, "unit": "cups", "item": "orzo pasta", "note": ""},
                {"amount": 1, "unit": "can", "item": "chickpeas", "note": "drained & patted dry"},
                {"amount": 1, "unit": "", "item": "English cucumber", "note": "diced"},
                {"amount": 1.5, "unit": "cups", "item": "cherry tomatoes", "note": "halved"},
                {"amount": 0.75, "unit": "cup", "item": "crumbled feta", "note": ""},
                {"amount": 0.5, "unit": "cup", "item": "Kalamata olives", "note": "sliced"},
                {"amount": 3, "unit": "tbsp", "item": "extra-virgin olive oil", "note": ""},
                {"amount": 2, "unit": "tbsp", "item": "fresh lemon juice", "note": ""},
            ],
            "steps": [
                {"text": "Boil orzo in salted water until tender, drain, and rinse briefly under cool water.", "timer_mins": 9},
                {"text": "Whisk olive oil, lemon juice, dried oregano, minced garlic, salt, and pepper in a large serving bowl.", "timer_mins": 0},
                {"text": "Toss cooled orzo with chickpeas, cucumber, tomatoes, olives, and feta. Chill 15 minutes before serving.", "timer_mins": 15},
            ],
            "author": ada["id"],
        }),
        (marco_tok, {
            "title": "Fluffy Ricotta Lemon Pancakes",
            "summary": "Cloud-light Sunday morning pancakes brightened with fresh lemon zest and whipped egg whites.",
            "cuisine": "American",
            "category": "breakfast",
            "difficulty": "medium",
            "tags": ["vegetarian", "comfort"],
            "prep_mins": 15,
            "cook_mins": 15,
            "servings": 4,
            "calories": 360,
            "ingredients": [
                {"amount": 1, "unit": "cup", "item": "whole-milk ricotta", "note": ""},
                {"amount": 1.25, "unit": "cups", "item": "all-purpose flour", "note": ""},
                {"amount": 3, "unit": "", "item": "large eggs", "note": "separated"},
                {"amount": 0.75, "unit": "cup", "item": "milk", "note": ""},
                {"amount": 2, "unit": "tbsp", "item": "fresh lemon zest", "note": ""},
                {"amount": 2, "unit": "tbsp", "item": "sugar", "note": ""},
                {"amount": 1.5, "unit": "tsp", "item": "baking powder", "note": ""},
            ],
            "steps": [
                {"text": "Whisk ricotta, egg yolks, milk, sugar, and lemon zest until smooth.", "timer_mins": 0},
                {"text": "In a clean bowl, beat egg whites to soft peaks.", "timer_mins": 2},
                {"text": "Stir flour, baking powder, and salt into the ricotta mix, then gently fold in whipped egg whites.", "timer_mins": 0},
                {"text": "Cook 1/4-cup scoops on a buttered griddle over medium-low heat until bubbles set and edges turn golden, ~2 minutes per side.", "timer_mins": 4},
            ],
            "author": marco["id"],
        }),
    ]

    ids = []
    for tok, r in recipes:
        code, created = req("POST", "/api/v1/c/recipes", r, token=tok)
        if code != 201:
            sys.exit(f"Failed seeding recipe {r['title']}: {code} {created}")
        ids.append(created["id"])
    print(f"Seeded {len(ids)} community recipes")

    # Seed community reviews
    reviews = [
        (marco_tok, {"recipe": ids[0], "author": marco["id"], "rating": 5, "comment": "Unbelievably fast and restaurant-level flavor! Added a soft-boiled egg on top.", "would_make_again": True}),
        (ada_tok, {"recipe": ids[1], "author": ada["id"], "rating": 5, "comment": "The sun-dried tomato cream sauce is ridiculous over crusty bread. Made this twice in one week.", "would_make_again": True}),
        (marco_tok, {"recipe": ids[2], "author": marco["id"], "rating": 4, "comment": "Super crispy without frying. Added pickled jalapeños for extra kick.", "would_make_again": True}),
        (ada_tok, {"recipe": ids[3], "author": ada["id"], "rating": 5, "comment": "Don't skip chilling the dough — the brown butter + flaky salt combo is 10/10.", "would_make_again": True}),
        (marco_tok, {"recipe": ids[4], "author": marco["id"], "rating": 5, "comment": "Holds up great in the fridge for 3 days of lunches.", "would_make_again": True}),
        (ada_tok, {"recipe": ids[5], "author": ada["id"], "rating": 5, "comment": "Worth whipping the egg whites! Best pancakes I've ever made.", "would_make_again": True}),
    ]
    for tok, rev in reviews:
        req("POST", "/api/v1/c/reviews", rev, token=tok)
    print(f"Seeded {len(reviews)} community reviews")

    # Seed Chef Ada's private Recipe Box saves
    req("POST", "/api/v1/batch", {
        "requests": [
            {"method": "POST", "collection": "saves", "body": {"recipe": ids[1], "user": ada["id"], "folder": "Favorites"}},
            {"method": "POST", "collection": "saves", "body": {"recipe": ids[3], "user": ada["id"], "folder": "Holiday"}},
            {"method": "POST", "collection": "saves", "body": {"recipe": ids[5], "user": ada["id"], "folder": "Want to Try"}},
        ]
    }, token=ada_tok)
    print("Seeded sample Recipe Box bookmarks")

print(f"\nReady! Open {base}/ for BafRecipes (use the printed setup link in bafbase stdout for Admin UI at {base}/_/)")
print(f"Demo cooks: chef@recipes.local / chefpassword123   |   marco@recipes.local / marcopassword123")
PY
