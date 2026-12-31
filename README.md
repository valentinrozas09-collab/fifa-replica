# Tejo FC

Fútbol de discos 2D para el navegador: física determinista a 60 ticks, bots con roles tácticos y partidas en línea que no exponen la IP de los jugadores.

Es un juego original (nombre, equipos, canchas, gráficos y sonidos propios) construido sobre la especificación técnica del documento *Arquitectura y Réplica Técnica de HaxBall*. No usa código ni recursos de HaxBall y no tiene relación con ese juego.

## Jugar

**Sin instalar nada:** abrir `dist/tejo-fc.html` en el navegador (contra bots o dos personas en el mismo teclado).

**Con partidas en línea** (Node 20 o superior):

```bash
npm install
```

```bash
npm start
```

Después, abrir <http://localhost:3000>.

| | Moverse | Correr más rápido | Patear |
|---|---|---|---|
| Un jugador | Flechas o WASD | Espacio o Enter | X, K o Shift |
| Dos: Red | WASD | Espacio | F o Shift izquierdo |
| Dos: Blue | Flechas | Enter | L o Shift derecho |

La patada se carga manteniendo la tecla y sale al soltarla: un toque da la potencia base y un segundo da 2,2 veces más. El aro alrededor del tejo muestra la carga.

`Esc` pausa o abre la sala. `T` abre el chat en línea. En celular aparecen palanca y botones.

El tamaño de cancha (Normal, Grande, Enorme o Gigante) se elige en el menú y vale para cualquier cancha, también las importadas. Los botones − y + alejan o acercan la cámara.

## Publicar el servidor

El repositorio trae `render.yaml` y `Dockerfile` listos. Los pasos, las variables y qué hacer si alguien no puede entrar están en [`docs/servidor.md`](docs/servidor.md).

Qué datos ve cada parte está en [`docs/privacidad.md`](docs/privacidad.md).

## Código

| Carpeta | Contenido | Sección del documento |
|---|---|---|
| `src/core` | Física, estadios, reglas y máquina de estados | 2, 3, 4, 5 |
| `src/ai` | Bots: percepción, táctica y control | 7 |
| `src/net` | Protocolo binario, anfitrión, cliente y conexión por el servidor | 6 |
| `src/render` | Canvas 2D, cámara, pisos y sonido | 8 |
| `src/ui` | Menú, sala, HUD y controles | 8 |
| `server` | Archivos estáticos, salas y retransmisión | 6 |

`docs/especificacion.md` detalla cómo se cumple cada punto y qué se resolvió distinto.
`stadiums/ejemplo.json` sirve de base para crear canchas e importarlas desde el menú.

## Pruebas

```bash
npm test
```

```bash
npm run test:e2e
```

La segunda abre Chromium con Playwright, que tiene que estar instalado aparte.
