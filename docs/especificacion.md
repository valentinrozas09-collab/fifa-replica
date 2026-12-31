# Cumplimiento de la especificación

## Implementado tal como lo pide el documento

| Sección | Punto | Dónde | Prueba |
|---|---|---|---|
| 2.1 | Parámetros de jugador y pelota | `core/constants.js` | velocidad terminal 2,4 y 1,68 px/tick |
| 2.2 | Euler semi-implícito y diagonal normalizada | `core/physics.js` `integrate` | diagonal = recta |
| 3.1 | Disco contra disco, restitución = producto de `bCoef` | `collideDiscs` | conservación de impulso |
| 3.2 | Patada: margen de 4 px, impulso base 5, sin repetición automática | `core/game.js` `tryKick` | una patada por pulsación |
| 3.3 | Segmentos, arcos, vértices y planos | `core/physics.js` | arco por dentro, por fuera y fuera de sector |
| 4 | Estadios JSON con validación | `core/stadium.js` | archivos inválidos rechazados |
| 4.1 | Máscaras de bits | `canCollide` | exigidas en ambos sentidos |
| 5 | Máquina de seis estados, gol de oro | `core/game.js` `step` | recorrido completo |
| 5.1 | Gol por cruce de segmentos | `checkGoal` | gol a 80 px/tick |
| 6 | Estrella con autoridad del anfitrión, a través del servidor (ver abajo) | `net/relay.js`, `server/` | sala real en Chromium |
| 6.1 | Autoridad del anfitrión, predicción, reconciliación, interpolación, binario | `net/host.js`, `net/client.js`, `net/protocol.js` | 120 ms ± 40 ms con 10 % de pérdida |
| 7 | Bots con la misma entrada que una persona, tres capas, cuatro niveles | `ai/bots.js` | juego en todas las canchas |
| 8 | Orden de pintado, halo propio, cámara 70/30 | `render/renderer.js` | capturas |

## Huecos del documento y cómo se resolvieron

- **Barreras de saque.** El punto 5.3 deja la barrera solo para el equipo que no saca, con lo que quien saca podría invadir el campo rival antes de tocar la pelota. Acá quien saca puede entrar al círculo desde su lado, pero no pasar la mitad.
- **Saque demorado.** El documento no prevé que nadie toque la pelota. A los 10 segundos la barrera se levanta sola.
- **Túnel en paredes.** El documento lo contempla para el gol, no para las paredes. Se agregó la misma verificación por recorrido.
- **Pelota cerca del jugador propio.** Con interpolación pura, el jugador (presente) y la pelota (pasado) se verían superpuestos. Al acercarse se muestra la pelota predicha.
- **Punto de aproximación de los bots.** El algoritmo del 7.2 se traba cuando dos bots se enfrentan de frente o contra una pared. Se agregaron gambeta lateral y salida de bloqueo.
- **Goles en contra.** Un desvío del defensor tras un remate rival reciente se acredita al que remató.

## Distinto a propósito

- **WebRTC solo dentro de la misma red.** La sección 6 propone conexión directa entre navegadores, que muestra a cada jugador la IP del otro. Por decisión de privacidad, entre redes distintas el partido pasa por el servidor; en la misma red se usa un atajo directo con nombres mDNS y sin STUN (`net/local.js`). Se pierde algo de respuesta y se gana que funcione en redes que bloquean conexiones directas. Para disimular la demora, quien juega ve todo en el presente: su réplica simula también la pelota y a los rivales. Quien mira ve interpolado.
- Nombre, canchas, dibujo de tejos y pelota, y sonidos son propios. Los equipos son Red y Blue, en tonos propios y no los de la paleta sugerida en la sección 8.
- **Correr.** Un sexto bit de entrada multiplica la aceleración por 1,5: la velocidad máxima pasa de 2,4 a 3,6 px/tick. Sigue entrando en un byte.
- **Patada cargada.** El documento patea al apretar, con impulso fijo de 5. Acá se carga al mantener y sale al soltar, de 5 a 11 en un segundo. Tras soltar quedan 8 ticks de margen por si la pelota está llegando. Mientras se carga rige la aceleración reducida del documento (0,07).
- **Tamaño de cancha.** Escala todas las distancias del estadio, arcos incluidos, y deja igual tejos, pelota y obstáculos.
- El aro blanco del documento ahora es un aro que se llena con la carga.

## Límites conocidos

- Si el anfitrión se va, la partida termina: no hay migración de anfitrión. Un corte breve sí se recupera: la sala lo espera 30 segundos y a cada invitado se le guarda el lugar 25.
- El anfitrión tiene ventaja de latencia y su navegador es la autoridad: el modelo no impide trampas de quien aloja.
