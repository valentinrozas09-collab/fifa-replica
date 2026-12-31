# Poner Tejo FC en línea

El servidor entrega el juego, maneja las salas y retransmite los partidos. No los calcula: eso lo hace el navegador del anfitrión. Por eso alcanza con un plan chico. Necesita HTTPS y WebSocket; un alojamiento de archivos estáticos no sirve.

## Render (gratis)

1. Entrar a <https://dashboard.render.com> con la cuenta de GitHub.
2. **New > Blueprint**, elegir este repositorio y la rama que tiene `render.yaml`.
3. Confirmar. No hay que completar ningún dato.
4. Abrir la dirección `https://….onrender.com` que muestra Render.
5. En el juego: **En línea > Crear sala > Copiar invitación** y mandar el enlace.

El plan gratuito duerme el servicio tras 15 minutos sin tráfico: la primera visita después de eso tarda cerca de un minuto. Con una sala abierta el juego manda una señal cada 4 minutos para que no se duerma. Si Render reinicia el servicio, los invitados ven "Reconectando…" y vuelven solos a su lugar, con el mismo código de sala.

La región es Virginia (`render.yaml`). Como el partido pasa por el servidor, conviene la más cercana a los jugadores; después de crear el servicio no se puede cambiar.

Consumo estimado en un 3 contra 3: unos 25 MB de salida por invitado y por hora, sin contar encabezados de red.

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

## Demora

El número de arriba a la derecha, en la pantalla de quien entró a la sala, es la ida y vuelta hasta el anfitrión.

- **Con "misma red":** va directo por el wifi. Lo esperable son pocos milisegundos.
- **Sin ese texto:** pasa por el servidor. Cada dato hace el recorrido dos veces (invitado, servidor, anfitrión y vuelta), así que desde Argentina a Virginia son unos 340 a 400 ms.

Si dos equipos del mismo wifi no muestran "misma red", suele ser porque uno usa datos móviles o VPN, porque la red es "de invitados" y aísla los equipos, o porque el navegador no ofrece nombres ocultos. El partido sigue por el servidor.

Para jugar entre casas con menos demora, lo que más ayuda es un servidor más cercano, por ejemplo en São Paulo.

## Si alguien no logra entrar

El juego usa la misma conexión segura que cualquier página web, así que funciona en casi todas las redes. Si falla, revisar que el código de sala esté bien y que la red no bloquee WebSocket.
