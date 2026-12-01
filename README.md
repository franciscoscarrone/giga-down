# GigaDown

Descargador personal de videos sin marca de agua. Pegás (o compartís) el link de un video de
**TikTok**, de un post de **X** (ex Twitter) o de un reel o video de **Instagram** y la app te
devuelve el video listo para guardar en el celular o la compu, o **solo el audio en MP3**. No
hace falta decir de qué red es: se detecta por el link.

> **Uso personal.** No se publica ni se promociona. Respetá los derechos de autor de lo que
> descargás y los términos de cada plataforma.

- **Producción:** https://giga-down.vercel.app
- **Stack:** Next.js 16 (App Router) · TypeScript estricto · Tailwind CSS 4 · Zod 4 · Vitest ·
  ESLint + Prettier · Vercel (Hobby)

## Cómo funciona

1. La app manda el link a `POST /api/resolve` (una función de Vercel).
2. El **registry** mira el link y elige la plataforma (TikTok, X o Instagram). Esa plataforma le
   pregunta a sus **proveedores** en orden hasta que uno responde:
   - **TikTok:** la API pública de [tikwm](https://www.tikwm.com).
   - **X:** la API pública de [FxTwitter](https://docs.fxembed.com) y, de respaldo, el endpoint
     de embeds de X (`cdn.syndication.twimg.com`).
   - **Instagram:** la página pública del post en Instagram y, de respaldo,
     [Snapsave](https://snapsave.app), una web de descargas.
3. La respuesta se normaliza a un `MediaResult`: autor, título y uno o más **videos** (un post de
   X puede tener hasta cuatro y un álbum de Instagram, más), cada uno con portada, duración, tamaño
   en píxeles y sus **variantes** (calidad, con o sin marca, URL, peso). No todos los proveedores
   informan todo: en Instagram, Snapsave no trae el texto del post.
4. El navegador baja el archivo **directo del CDN** de la plataforma. El video nunca pasa por
   Vercel (las funciones tienen un límite de 4,5 MB por respuesta y un video de 20 s ya pesa
   ~5 MB): la API solo devuelve un JSON chico.
5. Si elegís **Solo audio (MP3)**, el navegador baja el video igual y le saca el audio en el
   dispositivo: lo decodifica con Web Audio y lo pasa a MP3 en un Web Worker. Tampoco pasa nada
   por Vercel.

```mermaid
flowchart LR
  U[Celular / laptop] -- "POST /api/resolve { url }" --> API[Route handler<br/>Vercel]
  API -- "registry.resolve(url)" --> R[core/registry]
  R -- "detect() → plataforma" --> P[platforms/tiktok]
  R -- "detect() → plataforma" --> X[platforms/x]
  R -- "detect() → plataforma" --> I[platforms/instagram]
  P -- "providers en orden<br/>(fallback)" --> T[tikwm]
  X -- "providers en orden<br/>(fallback)" --> F[FxTwitter] & S[embeds de X]
  I -- "providers en orden<br/>(fallback)" --> IG[página de Instagram] & SS[Snapsave]
  API -- "{ ok, data: MediaResult }" --> U
  U == "fetch del MP4 directo" ==> CDN[(CDN de TikTok / video.twimg.com / cdninstagram)]
```

### Capas

```
src/
  app/                       Next.js: páginas, manifest y route handlers (finos)
    api/resolve/route.ts     POST { url } → { ok: true, data: MediaResult } | { ok: false, error }
    api/auth/route.ts        GET → valida la clave de acceso del header
  core/                      Dominio puro, sin dependencias de Next
    types.ts                 MediaResult, MediaItem, MediaVariant, Platform, Provider (Zod)
    errors.ts                AppError y códigos de error → status HTTP
    registry.ts              Detección por URL, timeout por proveedor y fallback
    url.ts                   Extrae el link de un texto compartido
  platforms/
    index.ts                 Lista de plataformas habilitadas + registry de la app
    media.ts                 Común a los proveedores: calidad por resolución, tamaños con HEAD, /N
    tiktok/
      detect.ts              ¿Es un link de video de TikTok? (incluye vm./vt.tiktok.com)
      providers/tikwm.ts     Adaptador: llama a tikwm y normaliza a MediaResult
      index.ts               Define la plataforma y su lista ordenada de proveedores
    x/
      detect.ts              ¿Es un link a un post de X? (x.com, twitter.com, fxtwitter…)
      media.ts               Variantes a partir de los MP4 de video.twimg.com y etiquetas
      providers/fxtwitter.ts Adaptador de FxTwitter (principal)
      providers/syndication.ts Adaptador del endpoint de embeds de X (respaldo)
      index.ts               Plataforma X: FxTwitter primero, embeds de X después
    instagram/
      detect.ts              ¿Es un link a un post de Instagram? (reel, p, tv, share y dominios "fix")
      common.ts              Lo que comparten sus proveedores: links del CDN, calidad, autor
      author.ts              Autor del post, leído de la página pública de Instagram (extra)
      providers/instagram-page.ts Lee el post de su página pública en Instagram (principal)
      providers/snapsave.ts  Adaptador de Snapsave: desempaqueta su respuesta (respaldo)
      index.ts               Plataforma Instagram: la página primero, Snapsave después
  lib/                       Utilidades: auth, env, respuestas de la API, throttle, formato
    client/                  Solo navegador: llamada a la API, descarga, historial, preferencias
      audio.ts               Solo audio: decodifica el audio del MP4 y coordina el worker de MP3
      mp3.ts                 Codificación a MP3 con LAME (solo la carga el worker)
  components/                UI (cliente)
  hooks/                     Hooks de estado del cliente (localStorage vía useSyncExternalStore)
```

Reglas: los componentes y los route handlers no tienen lógica de negocio; `core/` no conoce a
Next ni a ningún proveedor; cada proveedor traduce su respuesta al modelo de `core/`.

### Contratos

```ts
interface Platform {
  id: string; // "tiktok"
  name: string; // "TikTok"
  watermarked: boolean; // ¿pone marca de agua? Cambia el texto del botón de descarga
  defaultQuality: Quality; // calidad preseleccionada hasta que el usuario elige otra
  detect(url: URL): boolean; // pura, sin red (también corre en el navegador)
  providers: readonly Provider[]; // en orden de preferencia
}

interface Provider {
  id: string; // "tikwm"
  resolve(url: string, context: { signal: AbortSignal }): Promise<MediaResult>;
}
```

- El registry prueba los proveedores en orden. Si uno falla (error, respuesta inválida o
  timeout), pasa al siguiente. Si fallan todos, informa el error más útil (`NO_VIDEO` le gana a
  `NOT_FOUND`, que le gana a `RATE_LIMITED`, que le gana a `TIMEOUT`, etc.).
- Un `MediaResult` tiene `items` (uno o más videos) y, opcional, `selectedIndex`: el video que
  pide el link (`x.com/…/video/2` o `instagram.com/p/…?img_index=2`). Las variantes van dentro de
  cada video.
- Las respuestas de la API tienen siempre la misma forma: `{ ok: true, data }` o
  `{ ok: false, error: { code, message } }`.

| Código            | HTTP | Cuándo                                                   |
| ----------------- | ---- | -------------------------------------------------------- |
| `UNSUPPORTED_URL` | 422  | El link no es de ninguna plataforma soportada            |
| `NOT_FOUND`       | 404  | El video no existe, es privado o el link está incompleto |
| `NO_VIDEO`        | 422  | La publicación existe pero no tiene videos (fotos/texto) |
| `PROVIDER_ERROR`  | 502  | El proveedor falló o respondió algo inesperado           |
| `RATE_LIMITED`    | 429  | El proveedor está limitando pedidos (`Retry-After: 2`)   |
| `UNAUTHORIZED`    | 401  | Falta la clave de acceso o es incorrecta                 |
| `TIMEOUT`         | 504  | El proveedor no respondió a tiempo                       |
| `INVALID_REQUEST` | 400  | El body no es `{ "url": string }`                        |
| `INTERNAL_ERROR`  | 500  | Error inesperado (se loguea; el detalle no se expone)    |

## Correrlo local

Requisitos: Node.js 24 y npm.

```bash
npm install
```

```bash
cp .env.example .env.local
```

```bash
npm run dev
```

Abrí http://localhost:3000. Sin `ACCESS_KEY` en `.env.local`, la app queda abierta.

| Script              | Qué hace                                        |
| ------------------- | ----------------------------------------------- |
| `npm run dev`       | Servidor de desarrollo                          |
| `npm run build`     | Build de producción                             |
| `npm run lint`      | ESLint                                          |
| `npm run typecheck` | Genera los tipos de rutas de Next y corre `tsc` |
| `npm run test`      | Tests con Vitest (sin red: `fetch` mockeado)    |
| `npm run format`    | Prettier                                        |
| `npm run check`     | lint + typecheck + test + build                 |

Los íconos de la PWA se generan con `node scripts/generate-icons.mjs` (solo hace falta si cambia
el logo; los PNG están versionados).

## Variables de entorno

| Variable              | Obligatoria | Default | Descripción                                                                                           |
| --------------------- | ----------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `ACCESS_KEY`          | No          | —       | Clave de acceso. Si está, la app la pide una vez por dispositivo y la API la exige en `x-access-key`. |
| `PROVIDER_TIMEOUT_MS` | No          | `10000` | Timeout por proveedor (entre 1000 y 60000 ms). Snapsave tiene el suyo: 45 s.                          |

Generá una clave larga y aleatoria:

```bash
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

Nunca la pongas en el código ni en un commit: va en `.env.local` (ignorado por git) y en Vercel.

## Deploy

El proyecto de Vercel está conectado al repo de GitHub: **cada push a `main` despliega solo** a
producción, y cada PR genera un preview.

Para cargar o cambiar la clave de acceso:

1. Vercel → proyecto **giga-down** → **Settings → Environment Variables**.
2. Agregá `ACCESS_KEY` con tu clave, marcada para **Production** (y **Preview** si querés).
3. **Deployments** → último deploy → **⋯ → Redeploy**. La página lee la variable al construirse,
   así que sin redeploy no toma el cambio.

CI: GitHub Actions corre lint, formato, typecheck, tests y build en cada push y PR
(`.github/workflows/ci.yml`).

## Cómo agregar una red social nueva

Ejemplo: Facebook con un proveedor hipotético `ejemplo`. Solo se tocan archivos nuevos y una
línea del registro.

1. **Detección** — `src/platforms/facebook/detect.ts`:

   ```ts
   import { normalizedHost } from "@/core/url";

   export function isFacebookVideoUrl(url: URL): boolean {
     return normalizedHost(url) === "facebook.com" && /^\/reel\/\d+\/?$/.test(url.pathname);
   }
   ```

2. **Proveedor** — `src/platforms/facebook/providers/ejemplo.ts`: llamá a la API con la señal
   del registry, validá la respuesta con Zod y devolvé un `MediaResult`. Lanzá `AppError` con el
   código que corresponda (`NOT_FOUND`, `RATE_LIMITED`, `PROVIDER_ERROR`…).

   ```ts
   import { z } from "zod";
   import { AppError } from "@/core/errors";
   import type { Provider } from "@/core/types";

   const responseSchema = z.object({
     id: z.string(),
     user: z.string(),
     caption: z.string(),
     video: z.url(),
   });

   export const ejemploProvider: Provider = {
     id: "ejemplo",
     async resolve(url, { signal }) {
       const response = await fetch(`https://api.ejemplo.com/?url=${encodeURIComponent(url)}`, {
         signal,
       });
       if (response.status === 404) throw new AppError("NOT_FOUND");
       if (!response.ok) throw new AppError("PROVIDER_ERROR", `ejemplo: HTTP ${response.status}`);
       const data = responseSchema.parse(await response.json());
       return {
         platform: "facebook",
         provider: "ejemplo",
         id: data.id,
         sourceUrl: url,
         author: { username: data.user },
         title: data.caption,
         items: [
           {
             id: data.id,
             variants: [
               {
                 id: "sd",
                 quality: "sd",
                 watermark: false,
                 url: data.video,
                 mimeType: "video/mp4",
               },
             ],
           },
         ],
       };
     },
   };
   ```

3. **Plataforma** — `src/platforms/facebook/index.ts`:

   ```ts
   import type { Platform } from "@/core/types";
   import { isFacebookVideoUrl } from "./detect";
   import { ejemploProvider } from "./providers/ejemplo";

   export const facebook: Platform = {
     id: "facebook",
     name: "Facebook",
     watermarked: false,
     defaultQuality: "hd",
     detect: isFacebookVideoUrl,
     providers: [ejemploProvider],
   };
   ```

4. **Registro** — `src/platforms/index.ts`:

   ```ts
   export const platforms: readonly Platform[] = [tiktok, x, instagram, facebook];
   ```

5. **Tests** — copiá el patrón de `src/platforms/tiktok/`, `src/platforms/x/` o
   `src/platforms/instagram/`: tests de `detect` y del adaptador con un fixture de una respuesta
   real y `fetch` mockeado.

6. **Logo (opcional)** — sumá el path SVG de la red a `src/components/platform-icon.tsx` para que
   el campo muestre su ícono al detectarla. Sin logo, la app funciona igual.

La UI, la API, el historial y la descarga funcionan sin cambios: la validación del cliente y los
textos ("Funciona con TikTok, X, Instagram y Facebook") salen del mismo registro.

Para sumar **otro proveedor de TikTok** (por ejemplo, un proxy propio como respaldo), creá
`src/platforms/tiktok/providers/<nombre>.ts` y agregalo a la lista `providers` de
`src/platforms/tiktok/index.ts` en el orden que quieras.

## Usarlo desde el celular

### Android: menú Compartir

En Android, la app muestra la sección **Agregá GigaDown a Compartir**:

1. Abrí la app en **Chrome** y tocá **Instalar GigaDown**. Chrome habilita el botón recién después
   de que tocaste la página y pasaste al menos 30 segundos en ella. Mientras tanto, o en otros
   navegadores, usá el menú **⋮** → **Instalar app** (o _Agregar a la pantalla principal_ →
   _Instalar_).
2. En TikTok, en el video: **Compartir → Más** (o _Otras apps_) → **GigaDown**. En X, en el
   post: **Compartir** (la flecha) → la opción de compartir con otras apps → **GigaDown**. En
   Instagram: el avión de papel → la opción de compartir con otras apps → **GigaDown** (si no
   aparece, **Copiar enlace** y pegalo en la app).
3. GigaDown se abre con el link y lo resuelve solo. Tocá **Descargar**: queda en Descargas y en
   la galería. Si en cambio se abre el reproductor, tocá **⋮ → Descargar**.

Si GigaDown no aparece en el menú, desinstalala y volvé a instalarla desde Chrome (el menú
Compartir solo lo ofrecen las apps instaladas como WebAPK).

### iPhone: Atajo

En iOS las apps web no reciben contenido compartido, así que se usa un Atajo que abre GigaDown
con `?url=<link>`. En iPhone y iPad, la app muestra la sección **Agregá GigaDown a Compartir**:

1. Desde Safari, tocá **Agregar el atajo** y aceptá la descarga.
2. Abrí el archivo desde las descargas de Safari o desde **Archivos → Descargas**, y confirmá en
   la app Atajos. iOS siempre pide esa confirmación: una página web no puede instalar un atajo
   por su cuenta.
3. Para usarlo: en TikTok, **Compartir → Más (···)** → **GigaDown**; en X, **Compartir** (la
   flecha) → la opción de compartir con otras apps → **GigaDown**; en Instagram, el avión de papel
   → la opción de compartir con otras apps → **GigaDown**. También podés tocar **Copiar enlace** y
   ejecutar el atajo desde la pantalla de inicio (usa el portapapeles).

Se abre en Safari y resuelve el video solo. Tocá **Descargar** y después **Guardar en Fotos** →
**Guardar video**.

**Para cambiar el atajo:** `public/GigaDown.shortcut` está firmado por Apple para cualquier
persona y lleva adentro la URL de producción. No lo edites: un byte distinto invalida la firma.
Exportalo de nuevo desde Atajos, con la opción **Cualquier persona**, y reemplazá el archivo. El
certificado de la firma actual vence el 30/11/2027.

**Para armarlo a mano:**

1. Abrí **Atajos** → **+** (nuevo atajo). Tocá el nombre de arriba → **Renombrar** → `GigaDown`.
2. Tocá **ⓘ** (Detalles) → activá **Mostrar en la hoja para compartir** → Listo.
3. En el primer bloque (_Recibir … de Compartir_): tocá el tipo de entrada y dejá solo **URL** y
   **Texto**. En _Si no hay entrada_ elegí **Obtener portapapeles**.
4. Agregá la acción **Codificar URL** (de _Codificar/decodificar URL_) y dejá **Entrada del
   atajo** como valor a codificar.
5. Agregá la acción **Texto** y escribí `https://giga-down.vercel.app/?url=` seguido de la
   variable **Texto codificado URL** (tocá _Variables_ arriba del teclado).
6. Agregá la acción **Abrir URL** con la variable **Texto**.

## Decisiones

Lo que no estaba definido de entrada y decidí durante el desarrollo:

- **npm** como gestor (ya estaba instalado; Vercel lo detecta solo). Node 24 fijado en
  `engines` y `.nvmrc`.
- **Sin shadcn/Radix.** Son pocos controles (input, botones, un selector de calidad): con
  Tailwind y componentes propios alcanza y no sumamos dependencias. Los colores son tokens CSS
  (`src/app/globals.css`) con modo claro/oscuro según el sistema.
- **El registry recibe las plataformas por parámetro** (`createRegistry(platforms)`), así `core/`
  no depende de `platforms/`. El registro de la app vive en `src/platforms/index.ts`.
- **Códigos de error extra:** `INVALID_REQUEST` (body mal formado) e `INTERNAL_ERROR` (error
  inesperado), además de `NETWORK_ERROR` solo en el cliente (sin conexión).
- **tikwm siempre con `hd=1`**, para tener la versión estándar y la HD en una sola llamada. Si
  tikwm repite el link sin marca en `wmplay`, no se ofrece la variante "con marca".
- **Botón de instalar en Android, con alternativa manual.** `beforeinstallprompt` solo existe en
  Chromium y Chrome puede demorarlo, así que los pasos manuales se muestran hasta que llega. El
  aviso se captura al cargar `src/lib/client/install-prompt.ts` y no en un componente: llega una
  sola vez y puede llegar con la pantalla de la clave abierta. Si la app ya está instalada y se
  abre en una pestaña de Chrome, siguen viéndose los pasos manuales: el navegador no avisa que ya
  está instalada.
- **Calidades:** se muestran todas las variantes sin marca, de menor a mayor. Por defecto se
  preselecciona **Estándar** (H.264: se reproduce en todos lados) y después se recuerda la última
  que elegiste. Si la descarga de la elegida falla, se prueba con las otras sin marca (de mayor a
  menor) y se avisa con un mensaje breve. En las pruebas, la HD de tikwm venía en H.265 (720p) y
  la estándar en H.264 (576p).
- **Límite de tikwm (~1 pedido/s):** se espacian las llamadas 1,1 s dentro de cada instancia y,
  si igual responde "Free Api Limit", se reintenta **una sola vez** a los 1,5 s. Nada de
  reintentos en el cliente: el botón **Reintentar** es manual.
- **Timeout por proveedor** de 10 s (configurable) con `AbortSignal`: si vence, el registry pasa
  al siguiente proveedor. Si el cliente corta la conexión, se cancela todo.
- **Clave de acceso:** viaja en el header `x-access-key`, se compara en tiempo constante
  (SHA-256 + `timingSafeEqual`) y nunca se loguea. `GET /api/auth` sirve para avisar en el
  momento si la clave es incorrecta. Se guarda en `localStorage` del dispositivo.
- **Historial:** guarda solo metadatos (los links del CDN vencen en horas); al tocar un elemento
  se vuelve a resolver el link original.
- **`localStorage` a prueba de fallos:** si el navegador lo bloquea, los datos quedan en memoria
  mientras dure la pestaña y la app sigue funcionando.
- **Descarga:** `fetch` a Blob con barra de progreso. En iPhone se usa la hoja de Compartir con el
  archivo (opción **Guardar video**, va directo a Fotos); en Android y escritorio, `<a download>`.
  Si el CDN bloqueara CORS, se abre el video en otra pestaña y se muestra un botón para hacerlo a
  mano.
- **Portadas con `<img>`** y no `next/image`: son URLs firmadas que vencen y optimizarlas gastaría
  cuota de Vercel sin beneficio.
- **`Referrer-Policy: no-referrer`** en toda la app: los CDN no lo necesitan y no exponemos la URL.
- **Sin service worker:** la app necesita red para funcionar y Chrome ya no exige uno para
  instalar la PWA ni para el menú Compartir.
- **La validación del cliente reusa el registry.** Eso incluye el código de los adaptadores en el
  bundle del navegador (pocos KB). Por eso los proveedores no deben leer secretos al importarse:
  si alguno los necesita, que los lea dentro de `resolve`.
- **Tipografías:** Geist (texto), Geist Mono (datos: duración, tamaños) y Bricolage Grotesque
  (titulares y marca).
- **Tamaños en unidades decimales** (1 MB = 1.000.000 bytes), como los muestran iOS y Android.

### Solo audio (MP3)

- **En el dispositivo, sin servidor.** Se baja el MP4 como siempre (ya llegaba entero al
  navegador), `decodeAudioData` le saca el audio y un Web Worker lo codifica a MP3 de 128 kbps con
  [`@breezystack/lamejs`](https://www.npmjs.com/package/@breezystack/lamejs) (LAME en JavaScript,
  LGPL-3.0). Hacerlo en Vercel se descartó: el límite de 4,5 MB por respuesta corta a los ~4,5 min
  de MP3, cobra CPU y el video pasaría por el servidor.
- **Qué audio trae cada red** (medido en diciembre de 2026): los tres CDN mandan AAC estéreo a
  44,1 kHz dentro del MP4. TikTok e Instagram, ~64 kbps en todas las calidades. X sube el audio con
  la calidad del video (32, 64 y 128 kbps en baja, estándar y HD), así que para el MP3 se baja la
  variante más liviana desde HD para arriba (`audioSourceVariant`). Un MP3 de 128 kbps no pierde
  nada que se note.
- **No se usa el MP3 que ya da tikwm** (`music`): es el "sonido" de TikTok, que no siempre es el
  audio del video. Si alguien habla arriba de una canción, ese MP3 trae solo la canción.
- **LAME solo en el worker.** `mp3-protocol.ts` (lo que comparten el hilo principal y el worker) no
  lo importa, así que la librería (~56 KB comprimida) se baja recién al convertir.
- **Por bloques de ~6,7 s**, y el hilo principal espera la respuesta del worker antes de mandar el
  siguiente: así no se acumulan copias del audio en memoria y la barra muestra el avance.
- **Tope de 10 minutos.** El audio decodificado ocupa ~21 MB por minuto (estéreo, 32 bits); más
  largo, un iPhone puede cerrar la pestaña. Arriba del tope la opción no aparece y la ayuda lo
  explica. Sin pista de audio (`hasAudio: false`: GIFs de X, reels sin sonido) tampoco aparece.
- **iPhone:** el MP3 se ofrece con la hoja de Compartir (botón **Guardar MP3** → Guardar en
  Archivos); Fotos no acepta audio. En Android y escritorio va a Descargas.

### X (ex Twitter)

- **Cómo lo resuelven los descargadores de X.** La mayoría (cobalt, yt-dlp y los sitios
  "ssstwitter") piden un _guest token_ anónimo y consultan la API interna de X (GraphQL), con el
  endpoint de embeds como respaldo. Lo descartamos como fuente principal: X bloquea los guest
  tokens desde IPs de datacenter (Vercel lo es) y cambia seguido los ids de las consultas.
- **FxTwitter primero.** Es open source (MIT), mantiene esa integración con X y ofrece una API
  pública (1000 pedidos/min por IP). En las pruebas resolvió todos los posts, incluidos videos
  dentro de "cards" y posts sensibles que el endpoint de embeds no muestra. vxtwitter quedó
  afuera: responde con el desafío de Cloudflare a los servidores.
- **Endpoint de embeds de X como respaldo** (`cdn.syndication.twimg.com/tweet-result`, el que
  usan los tweets incrustados): es de X, sin claves, y el token sale del id del post.
- **Descarga directa:** `video.twimg.com` responde con CORS abierto y sus links no vencen. Cada
  video trae 2 a 4 MP4 H.264 (p. ej. 270p, 360p, 720p y a veces 1080p) más un HLS que se ignora.
- **Calidad según el lado corto** del video (720 → HD, 1080 → Full HD); si dos MP4 caen en la
  misma, se ofrece el de mayor bitrate. En X se preselecciona **HD**.
- **La calidad elegida se recuerda por red**, porque no se corresponden (la Estándar de TikTok
  es 576p y la de X, 360p). Si la calidad recordada no existe en un video, se usa la más cercana.
- **Tamaños con `HEAD` al CDN**, en paralelo y con 2,5 s como máximo. Si no llegan, la calidad se
  muestra con una descripción en vez del peso.
- **Posts con varios videos:** la tarjeta muestra un selector ("Video 1 · 2 · 3"). Si el link
  trae `/video/N`, arranca en ese (X numera fotos y videos juntos, así que se cuenta igual).
- **Citas:** si el post cita a otro con video, ese video se suma al selector con la etiqueta
  "Cita de @usuario". Los GIF de X son MP4 y se bajan como video, con la etiqueta "GIF". No
  tienen pista de audio: no ofrecen MP3 y la tarjeta dice "Audio: no tiene".
- **Sin "marca de agua" en los textos de X:** X no la pone, así que el botón dice "Descargar
  video". Por eso cada plataforma declara `watermarked`.
- **Detección en el campo:** mientras pegás o escribís, el ícono a la izquierda pasa a ser el de
  la red detectada (logos de Simple Icons, CC0).

### Instagram

- **Primero, la página pública del post.** Es lo que recibe cualquiera que abre el link sin sesión:
  trae, en un `<script type="application/json">`, los datos con los que el reproductor web arma el
  post (`xig_polaris_media.if_not_gated_logged_out`): los MP4 progresivos (`video_versions`, con
  audio y video juntos), autor, texto, medidas, portada y los hijos de los álbumes. Se pide con un
  user-agent honesto (`GigaDown/1.0`) y responde en ~1 s. No es una API documentada: si Instagram
  cambia la página, o la muestra con login, sigue Snapsave.
- **Snapsave de respaldo.** Una web de descargas: se le hace el mismo pedido que su formulario
  (`POST /action.php`). Detalles:
  - La respuesta es un script empaquetado que escribe el HTML de los resultados; se desarma sin
    ejecutarlo (`unpackSnapsave`).
  - Los links pasan por `d.rapidcdn.app?token=<JWT>`, y el JWT trae el link original del CDN de
    Instagram: se usa ese, así la descarga no depende de un servicio más.
  - No trae el texto del post. El autor se busca aparte en la página de Instagram, mientras
    Snapsave responde, o se toma del link si lo trae (`instagram.com/usuario/reel/…`).
  - Se identifica como `GigaDown/1.0`, pero manda el `Origin` y el `Referer` de su formulario: sin
    eso, Cloudflare corta con un desafío.
  - Su demora varía mucho (de 1,5 a más de 30 s), así que tiene su propio timeout (45 s,
    `Provider.timeoutMs`) y la app avisa si la búsqueda se demora.
  - A algunos reels (~1 de cada 7 en noviembre de 2026) los reconoce pero manda el botón sin
    link (`href="&dl=1"`). Por eso dejó de ser el principal.
- **Historia.** Hasta noviembre de 2026 el único proveedor era [vxinstagram](https://vxinstagram.com),
  un servicio "fix" para Discord que por dentro le pide todo a Snapsave. Ese mes empezó a responder
  404 a casi todo (solo devolvía su caché) y se sacó. Los otros "fix" (kkinstagram, uuinstagram,
  eeinstagram…) solo les contestan a bots como Discord, y no nos hacemos pasar por uno. La página
  de embed ya no trae el video (junio de 2026), la API móvil pide login, yt-dlp necesita imitar a
  un navegador a nivel TLS y la instancia pública de cobalt no permite uso de terceros.
- **Sin login, a propósito.** Con cookies se verían más posts, pero arriesga la cuenta y deja un
  secreto en Vercel.
- **Calidad desde el link del CDN.** El parámetro `efg` trae el ancho del MP4 ("…C3.720…" en un
  vertical de 720x1280, "…C3.1280…" en un horizontal de 1280x720) y la duración. Como Instagram no
  sirve MP4 progresivos de más de 720p, el ancho se topea ahí (`cdnVideoDetails`).
- **Sin sonido, avisado.** La página dice `has_audio: false` cuando el MP4 no tiene pista de audio
  (pasa con algunos reels con música con licencia): no está en ningún otro archivo, ni siquiera en
  el DASH. La tarjeta lo muestra como "Audio: no tiene".
- **Solo se aceptan links de `cdninstagram.com` y `fbcdn.net`.** Las fuentes no tienen garantías:
  no pueden mandar a nadie a otro sitio.
- **`video.xx.fbcdn.net`.** Los links `instagram.*.fna.fbcdn.net` les responden a los navegadores con
  un redirect a ese host sin cabecera CORS, y la descarga falla. Desde el servidor no se ve: `fetch`
  de Node sigue el redirect y solo mira la respuesta final. Por eso se entregan ya apuntando ahí
  (`browserFriendlyUrl`). Es un comportamiento no documentado del CDN: si cambia, la app cae en
  "abrir en otra pestaña". Para verificar descargas de Instagram hay que usar un navegador real.
- **Un MP4 por video**, sin selector de calidad. Los álbumes usan el selector de X, y
  `?img_index=N` arranca en el video pedido (cuenta fotos y videos juntos, igual que Instagram).

## Limitaciones conocidas

- **Dependencia total de tikwm.** Es una API pública no oficial, gratuita y sin garantías: puede
  cambiar el formato, caerse o cerrar. La arquitectura permite sumar otro proveedor como respaldo
  sin tocar el resto.
- **X depende de FxTwitter**, un servicio de terceros. Si se cae, responde el endpoint de embeds
  de X, que no ve los videos dentro de "cards" ni los posts sensibles. Si X cambiara ese endpoint
  también, habría que sumar un proveedor propio con guest token (como cobalt) o autohospedar
  FxTwitter.
- **Posts privados o sensibles de X:** sin iniciar sesión, X no los muestra. Aparecen como "No
  encontramos ese video".
- **Instagram no tiene una fuente oficial.** La página pública del post no es una API: Instagram
  puede cambiarla, pedir login o limitar las IPs de Vercel. Snapsave, el respaldo, es una web de
  descargas sin API ni permiso para usarla así. Si las dos fallan, la app muestra "El servicio de
  descarga falló". La salida robusta es una API paga (con la clave en Vercel).
- **Cuando responde Snapsave, Instagram puede ser lento:** de 1,5 a 7 s desde Vercel, pero desde
  otras conexiones llegó a 35 s; si pasa los 45 s da "El servicio tardó demasiado". Un post que no
  existe también tarda en fallar, porque Snapsave tarda en decir que no lo encontró.
- **Qué no baja de Instagram.** Las cuentas privadas, el contenido con restricción de edad (requiere
  sesión) y las historias (el link se rechaza de entrada). Si un post no se ve sin sesión, Snapsave
  responde "Unable to connect to Instagram server", y la app lo muestra como "No encontramos ese
  video".
- **Algunos videos de Instagram vienen sin sonido** (en noviembre de 2026, 2 de 22 reels
  populares): el MP4 no tiene pista de audio y no hay otro archivo. La tarjeta lo avisa si la
  información vino de la página de Instagram; si respondió Snapsave, no se sabe hasta bajarlo.
- **Instagram llega hasta 720p**, y la calidad que muestra la app es aproximada: un horizontal de
  720 de ancho (405p) aparecería como HD. Si responde Snapsave, la tarjeta dice "Video sin
  descripción", y si además la página de Instagram no se puede leer y el link no trae el usuario,
  el autor queda como `@desconocido`.
- **Sin probar en Instagram:** los links `/share/` (no hubo ninguno real para probar), iPhone y
  Android reales, y Safari. Sí se probó en Chrome de escritorio y en tamaño de celular.
- **Límite de pedidos de tikwm (~1/s por IP).** Las funciones de Vercel salen por IPs
  compartidas, así que el límite puede aparecer aunque vos hagas un solo pedido. La app lo muestra
  como "Fueron muchos pedidos seguidos" y se resuelve reintentando a los segundos. El espaciado de
  1,1 s es por instancia, no global.
- **Los links de descarga vencen** (horas). Si un resultado quedó abierto mucho tiempo, la app
  avisa y ofrece buscarlo de nuevo.
- **Solo videos (y GIFs de X).** Las publicaciones de fotos (carruseles de TikTok, fotos de X e
  Instagram) no están soportadas todavía: la app avisa "Esa publicación no tiene video".
- **Pasar a MP3 tarda.** LAME en JavaScript convierte a ~6 veces la velocidad real en Chrome de
  escritorio (un reel de 49 s, ~8 s) y puede ser más lento en un celular. Además hay que bajar el
  video entero: con lo que tenemos no hay forma de pedir solo el audio.
- **MP3 sin probar en iPhone ni Android reales.** Se probó en Chrome de escritorio con las tres
  redes. Si Safari no pudiera decodificar el audio de un MP4, la app muestra "No se pudo leer el
  audio de este video"; el arreglo sería separar la pista AAC del MP4 antes de decodificarla.
- **HD en H.265:** puede no reproducirse en Windows sin la extensión HEVC, en Firefox o en
  Android viejos. Para esos casos está Estándar.
- **iOS no tiene share target** para apps web: se usa el Atajo, que abre Safari.
- **La clave de acceso no tiene límite de intentos.** Usá una clave larga y aleatoria.
