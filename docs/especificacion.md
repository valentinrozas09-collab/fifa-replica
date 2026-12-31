# Cumplimiento de la especificación

## Implementado tal como lo pide el documento

| Sección | Punto | Dónde | Prueba |
|---|---|---|---|
| 2.1 | Parámetros de jugador y pelota | `core/constants.js` | velocidad terminal 2,4 y 1,68 px/tick |
| 2.2 | Euler semi-implícito y diagonal normalizada | `core/physics.js` `integrate` | diagonal = recta |
| 3.1 | Disco contra disco, restitución = producto de `bCoef` | `collideDiscs` | conservación de impulso |
| 3.2 | Patada: margen de 4 px, impulso 5, sin repetición automática | `core/game.js` `tryKick` | una patada por pulsación |
| 3.3 | Segmentos, arcos, vértices y planos | `core/physics.js` | arco por dentro, por fuera y fuera de sector |
| 4 | Estadios JSON con validación | `core/stadium.js` | archivos inválidos rechazados |
| 4.1 | Máscaras de bits | `canCollide` | exigidas en ambos sentidos |
| 5 | Máquina de seis estados, gol de oro | `core/game.js` `step` | recorrido completo |
| 5.1 | Gol por cruce de segmentos | `checkGoal` | gol a 80 px/tick |
| 6 | Estrella P2P, señalización WebSocket, dos DataChannel | `net/rtc.js`, `server/` | sala real en Chromium |
| 6.1 | Autoridad del anfitrión, predicción, reconciliación, interpolación, binario | `net/host.js`, `net/client.js`, `net/protocol.js` | 120 ms ± 40 ms con 10 % de pérdida |
| 7 | Bots con entrada de 5 bits, tres capas, cuatro niveles | `ai/bots.js` | juego en todas las canchas |
| 8 | Orden de pintado, halo propio, cámara 70/30 | `render/renderer.js` | capturas |

## Huecos del documento y cómo se resolvieron

- **Barreras de saque.** El punto 5.3 deja la barrera solo para el equipo que no saca, con lo que quien saca podría invadir el campo rival antes de tocar la pelota. Acá quien saca puede entrar al círculo desde su lado, pero no pasar la mitad.
- **Saque demorado.** El documento no prevé que nadie toque la pelota. A los 10 segundos la barrera se levanta sola.
- **Túnel en paredes.** El documento lo contempla para el gol, no para las paredes. Se agregó la misma verificación por recorrido.
- **Pelota cerca del jugador propio.** Con interpolación pura, el jugador (presente) y la pelota (pasado) se verían superpuestos. Al acercarse se muestra la pelota predicha.
- **Punto de aproximación de los bots.** El algoritmo del 7.2 se traba cuando dos bots se enfrentan de frente o contra una pared. Se agregaron gambeta lateral y salida de bloqueo.
- **Goles en contra.** Un desvío del defensor tras un remate rival reciente se acredita al que remató.

## Distinto a propósito

- Nombre, equipos (Limón y Ciruela), colores, canchas, dibujo de tejos y pelota, y sonidos son propios; no se usó la paleta sugerida en la sección 8. En los archivos de cancha se conservan `red` y `blue` como identificadores técnicos.
- El aro blanco indica patada lista: se apaga al patear aunque se siga apretando.

## Límites conocidos

- Si el anfitrión se va, la partida termina: no hay migración de anfitrión.
- Sin TURN propio, algunas redes corporativas o móviles no van a poder conectarse.
- El anfitrión tiene ventaja de latencia y su navegador es la autoridad: el modelo no impide trampas de quien aloja.
