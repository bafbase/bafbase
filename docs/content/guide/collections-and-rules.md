+++
title = "Collections & Access Rules"
weight = 2
summary = "Strict emsql field types, foreign keys, declarative schema.json, filter expressions, and row-level authorization."
+++

## Collection Types

BafBase stores each collection as a real SQL table in `data.emsql` with transactional DDL:

- **`base`** — general-purpose records with automatic UUIDv7 `id`, `created`, and `updated` columns.
- **`auth`** — user collections that additionally include `email`, `password_hash`, `verified`, and auth endpoints (`/api/v1/auth/{collection}/...`).

## Strict Field Types

| Field Type | SQL Column | Notes |
| --- | --- | --- |
| `text` | `TEXT` | Optional `min`, `max`, `pattern` (regex) |
| `email` | `TEXT` | Validated email format |
| `url` | `TEXT` | Validated `http://` / `https://` URL |
| `int` | `INTEGER` | Optional `min`, `max` |
| `float` | `REAL` | Optional `min`, `max` |
| `bool` | `BOOLEAN` | Native boolean |
| `timestamp` | `TIMESTAMP` | RFC 3339 / UTC timestamp |
| `select` | `TEXT` | Enforced against `values: [...]` (or junction table when `max_select > 1`) |
| `json` | `JSON` | Native JSON value |
| `relation` | `TEXT` (`FOREIGN KEY`) | Enforced FK with `RESTRICT`, `CASCADE`, or `SET NULL`; multi-select uses a managed junction table |
| `file` | `TEXT` | Stored in `storage/{collection}/{record_id}/`; multi-file supported; orphans auto-cleaned on update/delete |

## Declarative `schema.json`

Drop a `schema.json` in your project root and `bafbase serve` creates any missing collections automatically on startup (skipping collections that already exist):

```json
[
  {
    "name": "users",
    "type": "auth",
    "fields": [
      { "name": "name", "type": "text", "required": true },
      { "name": "avatar", "type": "file", "max_size": 5242880 }
    ],
    "rules": {
      "list": "",
      "view": "",
      "create": "",
      "update": "id = @auth.id",
      "delete": "id = @auth.id"
    }
  },
  {
    "name": "posts",
    "type": "base",
    "fields": [
      { "name": "title", "type": "text", "required": true },
      { "name": "published", "type": "bool" },
      { "name": "author", "type": "relation", "target": "users", "required": true, "on_delete": "CASCADE" }
    ],
    "indexes": ["author", "published"],
    "rules": {
      "list": "published = true || author = @auth.id",
      "view": "published = true || author = @auth.id",
      "create": "@auth.id != '' && @body.author = @auth.id",
      "update": "author = @auth.id",
      "delete": "author = @auth.id"
    }
  }
]
```

## Access Rules

Every collection has five rules: `list`, `view`, `create`, `update`, and `delete`.

| Rule Value | Meaning |
| --- | --- |
| `null` (omitted) | **Admin only** (locked by default) |
| `""` (empty string) | **Public** (anyone can access) |
| `"@auth.id != ''"` | Any authenticated user |
| `"author = @auth.id"` | Record owner only (compiled straight into SQL `WHERE`) |
| `"author.role = 'editor'"` | Relation dot-path traversal (`EXISTS` / `JOIN` subquery) |

### Available Context Variables

- `@auth.id`, `@auth.email`, `@auth.collection`, `@auth.verified`, `@auth.<field>` — authenticated user claims
- `@body.<field>` — incoming request field values (useful on `create` / `update` rules)
- `@now` — current UTC timestamp

## Filter & Query Syntax

Pass `?filter=...&sort=-created&page=1&per_page=30&expand=author&fields=id,title` to any list endpoint:

| Operator | Meaning | Example |
| --- | --- | --- |
| `=`, `!=` | Equality | `published = true` |
| `<`, `<=`, `>`, `>=` | Comparison | `views >= 1000` |
| `~`, `!~` | Case-insensitive match (`ILIKE`) | `title ~ 'pasta'` |
| `in` | Set membership | `status in ('open', 'review')` |
| `&&`, `||`, `!` | Logical combinators | `published = true && !(archived = true)` |
| `rel.field` | Relation traversal | `author.name ~ 'Chef'` |

All filter literals are compiled into parameterized SQL placeholders — never string-concatenated.
