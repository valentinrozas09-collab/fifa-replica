# Poner Tejo FC en línea

El servidor entrega el juego y presenta a los jugadores. El partido viaja directo entre navegadores, así que alcanza con un plan mínimo. Necesita HTTPS y WebSocket; un alojamiento de archivos estáticos no sirve.

## Render (gratis)

1. Entrar a <https://dashboard.render.com> con la cuenta de GitHub.
2. **New > Blueprint**, elegir este repositorio y la rama que tiene `render.yaml`.
3. Dejar vacíos `TURN_URLS` y `TURN_SECRET` y confirmar.
4. Abrir la dirección `https://….onrender.com` que muestra Render.
5. En el juego: **En línea > Crear sala > Copiar invitación** y mandar el enlace.

El plan gratuito duerme el servicio tras 15 minutos sin tráfico: la primera visita después de eso tarda cerca de un minuto. Con una sala abierta el juego manda una señal cada 4 minutos para que no se duerma. Si Render reinicia el servicio, el partido sigue y la sala vuelve sola con el mismo código.

## Docker (cualquier otro alojamiento)

```bash
docker build -t tejo-fc .
```

```bash
docker run -p 3000:3000 tejo-fc
```

Delante hay que poner un proxy con HTTPS que deje pasar WebSocket y conserve el encabezado `Host`.

## Variables

| Variable | Uso |
|---|---|
| `PORT` | Puerto. 3000 por defecto |
| `TRUST_PROXY` | `1` si hay un proxy delante (Render, nginx). Toma la IP real del jugador para limitar conexiones. No activarla si el servidor está expuesto directo |
| `TURN_URLS`, `TURN_SECRET` | Servidor TURN tipo coturn con `use-auth-secret`. Varias direcciones van separadas por coma. El secreto no sale del servidor: cada jugador recibe una credencial que vence en un día |
| `ICE_SERVERS` | JSON con servidores STUN/TURN de credencial fija. Por defecto, el STUN público de Google. Lo que se ponga acá lo ve cualquier jugador |

## Si alguien no logra entrar

El mensaje "No se logró la conexión directa" indica que la red de una de las partes bloquea conexiones entre navegadores. Pasa en redes de empresa y en algunos datos móviles. Conviene probar con otra red o con otro anfitrión; la solución de fondo es configurar un TURN, que retransmite el partido.
