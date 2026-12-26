# Library Web

The landing page of Planet Library (`planet-library.txcloud.app`). The product
itself is the Library client (`apps/client`).

## Development

Run commands from the repository root with Yarn 4:

```bash
corepack yarn dev
corepack yarn build
corepack yarn test
```

The local dev server runs on http://localhost:5010.

`public/_worker.js` handles redirects and search indexing, including sending
the URLs of the retired web app to the client.
