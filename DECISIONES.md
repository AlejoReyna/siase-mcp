# Decisiones técnicas (`siase-mcp`)

Registro breve de decisiones tomadas cuando algo no estaba especificado al detalle.

1. **Licencia (MIT):** `AlejoReyna/siaseButWithMods` no incluye aún archivo `LICENSE` ni campo `license` en `package.json`. Se eligió MIT por ser la licencia estándar más simple; puede ajustarse si el repositorio principal adopta otra.
2. **Archivos de infraestructura adicionales:** Se incluyeron `.gitignore` (para evitar subir `node_modules/` y `dist/`) y `package-lock.json` (necesario para `npm ci` en CI).
3. **Versiones de tooling:** Se fijó `vitest@^4.1.12` (compatible con Node 20, 22, 24 y 26) y `typescript@^5.9.3` para mantener compatibilidad con `engines.node >= 20`.
4. **Publicación en npm (`release.yml`):** El workflow publica en cada tag `v*` usando `npm publish --provenance --access public` con `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`. El secreto `NPM_TOKEN` debe configurarse manualmente en Settings → Secrets and variables → Actions del repositorio en GitHub antes del primer tag.
