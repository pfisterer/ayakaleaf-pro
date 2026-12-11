# Template

We express sincere gratitude to yu-i-i/overleaf-cep for their invaluable contributions to the development of this module.

This module provides the Template Gallery feature in Overleaf, enabling users to create new projects from a variety of templates. It includes functionalities for managing templates, rendering template selection views, and handling project creation based on selected templates.

Original Source: https://github.com/yu-i-i/overleaf-cep/tree/ext-ce/services/web/modules/template-gallery
## Publish API

CI of a template repository (GitHub Actions, GitLab CI, …) can publish a zip and PDF it built itself as the next version of a template, without an Overleaf project and without compiling on the server.

```
POST /api/templates/:name/versions
Authorization: Bearer <token of scope templates>
Content-Type: multipart/form-data
```

- `:name` is the template's title, URL-encoded. If a template with this title exists, the upload becomes its next version: the version goes up by one, the files of the old version are deleted, fields that are not sent stay as they were, and the template is no longer linked to a source project. Otherwise a new template is created, owned by the token's user.
- Files: `zip` (the template's files) and `pdf` (its compiled PDF), both required, each at most `MAX_UPLOAD_SIZE` MB (default 50); the unpacked zip at most six times that and `maxEntitiesPerProject` files, as for an uploaded project.
- The zip must be a valid zip with at least one `.tex` file at its top level (a single top folder counts as the top, as when uploading a project). Entries with absolute paths, `..`, unnormalized paths or symbolic links are refused. The main document is found as Overleaf finds it for an uploaded zip (`main.tex` first, then the file with `\documentclass` nearest the top), unless the field `mainFile` names one.
- The PDF must start with `%PDF-`.
- Optional fields: `category` (a key of `OVERLEAF_TEMPLATE_CATEGORIES` or `all`, also as `/templates/<key>`), `license` (e.g. `cc_by_4.0`, `lppl_1.3c`, `mit`), `description` or `descriptionMD` (Markdown), `author` or `authorMD` (Markdown), `language` (spell check language, e.g. `en`, `de`), `compiler` (`pdflatex`, `latex`, `xelatex`, `lualatex`; default `pdflatex`), `imageName` (a TeX Live image of `ALL_TEX_LIVE_DOCKER_IMAGES`; default the current one), `mainFile`. A new template needs `category` and `license`.
- Answer: `201` (created) or `200` (new version) with `{"id", "name", "version", "url"}`; `400` with `{"message"}` for an invalid upload; `401` without a valid token; `403` if the token has another scope or its user is neither a site admin nor the templates user (`OVERLEAF_TEMPLATES_USER_ID`); `413` for files above the limits. Each publish is logged as `publish-template` (with `api: true`) in the user's audit log.

### Token

The API takes personal access tokens of the scope `templates` only. They are valid for one year, are listed (and can be deleted) with the user's Git authentication tokens in the account settings, and do not work for git-bridge, MCP or anything else; Git tokens in turn do not work for the publish API. A site admin or the templates user creates one in the container:

```sh
cd /overleaf/services/web && node modules/template-gallery/scripts/create-template-token.mjs --email=templates@example.com 2>/dev/null | tail -n 1
```

The token is the last line of the output and is shown nowhere else.

or, logged in, with `POST /oauth/personal-access-tokens` and the body `{"scope": "templates"}` (session and CSRF token, like the "Generate token" button).

### curl

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $OVERLEAF_TEMPLATES_TOKEN" \
  -F zip=@template.zip \
  -F pdf=@main.pdf \
  --form-string category=thesis \
  --form-string license=cc_by_4.0 \
  --form-string 'description=Thesis template of the **DHBW**.' \
  --form-string 'author=DHBW' \
  "https://overleaf.example.com/api/templates/$(jq -rn --arg n 'DHBW Thesis' '$n|@uri')/versions"
```

### GitHub Actions

```yaml
name: Publish template
on:
  push:
    tags: ['v*']
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: xu-cheng/latex-action@v3
        with:
          root_file: main.tex
      - name: Zip the template
        run: git archive --format=zip -o template.zip HEAD
      - name: Publish to the template gallery
        env:
          OVERLEAF_URL: https://overleaf.example.com
          OVERLEAF_TEMPLATES_TOKEN: ${{ secrets.OVERLEAF_TEMPLATES_TOKEN }}
          TEMPLATE_NAME: DHBW Thesis
        run: |
          name=$(jq -rn --arg n "$TEMPLATE_NAME" '$n|@uri')
          curl --fail-with-body \
            -H "Authorization: Bearer $OVERLEAF_TEMPLATES_TOKEN" \
            -F zip=@template.zip \
            -F pdf=@main.pdf \
            --form-string category=thesis \
            --form-string license=cc_by_4.0 \
            "$OVERLEAF_URL/api/templates/$name/versions"
```

`category` and `license` are only needed the first time; later runs may leave them out. Use `.gitattributes` with `export-ignore` to keep CI files out of `git archive`.
