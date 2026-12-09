# The4seasonsRVpark.com

This static website is for The 4 Seasons RV Park in Elm Creek, Nebraska.

## Project structure

- `index.html` - the public home page
- `assets/css/` - site styles
- `assets/img/` - campground photos
- `robots.txt`, `sitemap.xml` - crawler instructions and the public-page index

## Development

No build step is required. Serve the repository root with any static web server.

Install development tools:

```sh
npm install
```

Format the `robots.txt`, `sitemap.xml`, and `.gitignore` files:

```sh
npm run format
```

Check their formatting:

```sh
npm run format:check
```
