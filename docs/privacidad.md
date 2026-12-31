# Privacidad

| Dato | Otros jugadores | Tu servidor | El alojamiento (Render u otro) |
|---|---|---|---|
| Dirección IP de internet | No | En memoria, mientras dura la conexión, para limitar abusos. No se registra | Sí, como cualquier sitio web, y puede guardarla en sus registros |
| Apodo | Los de la sala | Pasa por él, no se guarda | No lo registra el juego |
| Chat | Los de la sala | Pasa por él, no se guarda. No está cifrado de punta a punta | Ídem |
| Nombre de la sala, cancha y cantidad de jugadores | Cualquiera, si la sala está en la lista | En memoria hasta que cierra | Ídem |
| Código de la sala | Quien vea la lista o reciba el enlace | En memoria. En el enlace va después del `#`, que los navegadores no envían | No figura en la dirección pedida |

- No se usan servidores de terceros.
- **Misma red:** cuando dos jugadores están en el mismo wifi, los datos del partido van directo de un equipo al otro. Se intercambian solo nombres ocultos (`….local`) que no sirven fuera de esa red, y se rechaza cualquier otra dirección. Los equipos sí se comunican por su dirección interna de esa red, igual que con una impresora o un televisor.
- **Redes distintas:** todo pasa por el servidor.
- No hay cuentas, cookies, estadísticas de uso ni publicidad.
- El apodo y las preferencias se guardan solo en el navegador de cada persona.
- En una sala que figura en la lista puede entrar cualquiera. Para jugar solo entre conocidos, destildar "Mostrarla en la lista".

Las pruebas verifican que ningún mensaje lleve una IP, que la conexión directa solo acepte nombres ocultos de la misma red y que el juego no haga pedidos a otros sitios.
