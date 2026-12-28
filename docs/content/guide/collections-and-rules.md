+++
title = "Collections & Access Rules"
weight = 2
summary = "Strict emsql field types, foreign keys, declarative schema.json, filter expressions, and row-level authorization."
+++

## Collection Types

BafBase stores each collection as a real SQL table in `data.emsql` with transactional DDL:

- **`base`** — general-purpose records with automatic UUIDv7 `id`, `created_at`, and `updated_at` columns.
- **`auth`** — user collections that additionally include `email`, `password_hash`, `verified`, and auth endpoints (`/api/v1/auth/{collection}/...`).
- **`view`** — a saved `SELECT` with its own `list` and `view` rules. See [Views](#views).

## Strict Field Types

| Field Type | SQL Column | Notes |
| --- | --- | --- |
| `text` | `TEXT` | Optional `min`, `max`, `pattern` (regex) |
| `email` | `TEXT` | Validated email format |
| `url` | `TEXT` | Validated `http://` / `https://` URL |
| `int` | `INTEGER` | Optional `min`, `max` |
| `float` | `REAL` | Optional `min`, `max` |
| `bool` | `BOOLEAN` | Native boolean |
| `datetime` | `TIMESTAMP` | RFC 3339 / UTC timestamp |
| `select` | `TEXT` | Enforced against `values: [...]` (or junction table when `max_select > 1`) |
| `json` | `TEXT` | Any JSON value |
| `relation` | `TEXT` (`FOREIGN KEY`) | Enforced FK; `on_delete` is `restrict` (default), `cascade`, or `set_null`; multi-select uses a managed junction table |
| `file` | `TEXT` | Stored in `storage/{collection}/{record_id}/`; multi-file supported; orphans auto-cleaned on update/delete |
| `password` | `TEXT` | Write-only Argon2id hash, never returned |

Every field also takes `required`, `unique` and `hidden` (only admins see it), and most take `default`, the value of new records that do not have one. For `datetime`, `"@now"` works as a default. `text`, `email`, `url` and single `select` fields with `"searchable": true` are found by `?search=`.

Fields and collections can be renamed without losing data. Fields have an `id` that stays the same, so when you change `fields` through the API, keep the ids. If you leave `fields`, `indexes` or `rules` out of a `PATCH`, they stay as they are.

## Declarative `schema.json`

Drop a `schema.json` in your project root and `bafbase serve` creates any missing collections automatically on startup (skipping collections that already exist):

```json
[
  {
    "name": "users",
    "kind": "auth",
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
    "kind": "base",
    "fields": [
      { "name": "title", "type": "text", "required": true },
      { "name": "published", "type": "bool" },
      { "name": "author", "type": "relation", "target": "users", "required": true, "on_delete": "cascade" }
    ],
    "indexes": [
      { "name": "idx_posts_author", "columns": ["author", "published"], "unique": false }
    ],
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

## Migrations

`schema.json` only adds collections. To change a schema that is in use, and repeat the change on other servers, use migrations:

```sh
mkdir bb_migrations
bafbase serve
```

Once that folder exists, every change to a collection in the Admin UI writes a file such as `1767225600_updated_posts.json` to it. Commit these files. On other machines, `bafbase serve` runs the ones that have not run yet before it starts. Each runs in one transaction. Turn the writing off in production with `--no-automigrate`.

```json
{
  "up": [
    { "op": "put_field", "collection": "posts", "field": { "name": "slug", "type": "text" } },
    { "op": "sql", "sql": "UPDATE posts SET slug = id WHERE slug IS NULL" }
  ],
  "down": [{ "op": "remove_field", "collection": "posts", "name": "slug" }]
}
```

| `op` | Input |
| --- | --- |
| `create_collection`, `save_collection` | `definition` (`save` creates or updates) |
| `import_collections` | `definitions` |
| `rename_collection`, `delete_collection` | `collection`, `to` |
| `put_field` | `collection`, `field`; `using` is an SQL expression that converts the old values when the type changes |
| `rename_field`, `remove_field` | `collection`, `name`, `to` |
| `set_rules` | `collection`, `rules` |
| `sql` | `sql`, a single statement |

| Command | Description |
| --- | --- |
| `bafbase migrate up` | Run what is pending |
| `bafbase migrate down [n]` | Undo the last `n` (default 1) |
| `bafbase migrate status` | List migrations and whether they have run |
| `bafbase migrate create <name>` | Write an empty migration file |
| `bafbase migrate collections` | Write a file with all present collections, to start from |
| `bafbase migrate history-sync` | Forget migrations whose files are gone |

Stop the server first, since only one process can open the database. In library mode, `app.migration(name, up, down)` adds migrations written in Baf.

## Views

A view is a saved query that clients read like any other collection, with filters, sorting, expand and rules. It is read-only.

```json
{
  "name": "author_stats",
  "kind": "view",
  "view_query": "SELECT author AS id, COUNT(*) AS posts, MAX(created_at) AS last_post FROM posts GROUP BY author",
  "rules": { "list": "", "view": "" }
}
```

The query needs a unique text `id`, and the fields come from the other columns. It cannot read system tables, passwords, or other views. **The rules of the collections in the query do not apply**, only those of the view, so select just what its readers may see. Types come from the columns and functions in the query; use `CAST(... AS INTEGER)` or the like where that is not enough. Changes in the source tables send no realtime events for the view.

## Access Rules

Every collection has five rules: `list`, `view`, `create`, `update`, and `delete`. Auth collections also have `manage`: who may set the email, password and verified state of others directly.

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
- `@billing.plans`, `@billing.features`, and `_billing` after a relation — [plans of the caller and of others](../billing/#plans-in-access-rules)

## Filter & Query Syntax

Pass `?filter=...&sort=-created_at&page=1&per_page=30&expand=author&fields=id,title` to any list endpoint:

| Operator | Meaning | Example |
| --- | --- | --- |
| `=`, `!=` | Equality | `published = true` |
| `<`, `<=`, `>`, `>=` | Comparison | `views >= 1000` |
| `~`, `!~` | Case-insensitive match (`ILIKE`) | `title ~ 'pasta'` |
| `in` | Set membership | `status in ('open', 'review')` |
| `&&`, `||`, `!` | Logical combinators | `published = true && !(archived = true)` |
| `rel.field` | Relation traversal, also through multi-relations | `author.name ~ 'Chef'` |
| `x_via_y.field` | Back-relation: records of `x` whose `y` is this record | `comments_via_post.approved = true` |
| `?=`, `?!=`, `?~`, ... | At least one related record matches | `comments_via_post.text ?~ 'great'` |

All filter literals are compiled into parameterized SQL placeholders — never string-concatenated.

As in PocketBase, a comparison through a multi-relation or a back-relation has to be true for all of the related records, unless its operator starts with `?`. On a multi-value field of the record itself, `tags = 'a'` is true if one of the values is `a`.

`expand=comments_via_post` puts the back-related records into the response, as far as their own rules allow.

Filters on fields that the caller cannot see are refused, so nobody can guess hidden values by filtering.

## Full-Text Search

Mark fields as `searchable`, and pass `?search=`:

```sh
curl 'http://127.0.0.1:8090/api/v1/c/posts?search=tomato%20pas'
```

It finds the records that have all of the words. The last part of a word can be missing, so this finds "pasta" too. The best matches come first, unless there is a `sort`. It works together with `filter`. Results by relevance have pages, but no cursor.
