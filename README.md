# Rubberfit Dashboard

Dashboard en vivo que unifica datos de **Shopify** (ventas, inventario, clientes) y **GoHighLevel** (pipeline, salud de la integración) para Rubberfit.

## Pestañas
- **Ventas** — total, ticket promedio, tendencia mensual, top productos.
- **Pipeline** — ganado / abierto / perdido (equivalente al Marketing Pipeline de GHL).
- **Clientes** — nuevos vs. recurrentes, tasa de recompra, top por gasto.
- **Inventario** — stock negativo, agotados, unidades.
- **Salud integración** — verifica que los últimos pedidos estén sincronizados en GHL.

## Local
```bash
npm install
SHOPIFY_STORE_URL=... SHOPIFY_ACCESS_TOKEN=... GHL_API_TOKEN=... GHL_LOCATION_ID=... npm start
# http://localhost:8080
```

## Variables de entorno
| Var | Uso |
|---|---|
| `SHOPIFY_STORE_URL` | dominio myshopify |
| `SHOPIFY_ACCESS_TOKEN` | token Admin API |
| `GHL_API_TOKEN` | token GHL |
| `GHL_LOCATION_ID` | location Rubberfit |
| `DASH_USER` / `DASH_PASSWORD` | auth básica (protege PII) |
| `PORT` | puerto (default 8080) |
| `CACHE_MS` | TTL de caché (default 10 min) |

## Deploy
Contenerizado (Dockerfile) y desplegado en Dokploy con Traefik + Let's Encrypt.
Los datos se cachean 10 min para respetar los rate limits de Shopify.
