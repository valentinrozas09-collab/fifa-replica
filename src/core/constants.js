// Valores de la especificación (secciones 2.1, 3.2, 4.1 y 5).
export const TPS = 60;
export const TICK_MS = 1000 / TPS;

// Capas de colisión: un bit por grupo.
export const GROUP = {
  ball: 1 << 0,
  red: 1 << 1,
  blue: 1 << 2,
  redKO: 1 << 3,
  blueKO: 1 << 4,
  wall: 1 << 5,
};
GROUP.all = 63;

// "red" y "blue" son los identificadores técnicos del formato de estadio.
// En pantalla los equipos son Limón (izquierda) y Ciruela (derecha).
export const SPEC = 0;
export const RED = 1;
export const BLUE = 2;
export const TEAM_NAME = ['Tribuna', 'Limón', 'Ciruela'];
export const teamGroup = (t) => (t === RED ? GROUP.red : GROUP.blue);
export const teamKO = (t) => (t === RED ? GROUP.redKO : GROUP.blueKO);
export const rival = (t) => (t === RED ? BLUE : RED);

export const PLAYER_PHYSICS = {
  radius: 15,
  bCoef: 0.5,
  invMass: 0.5,
  damping: 0.96,
  acceleration: 0.1,
  kickingAcceleration: 0.07,
  kickingDamping: 0.96,
  kickStrength: 5,
  sprintFactor: 1.5, // aceleración (y por lo tanto velocidad máxima) al correr
  chargeFactor: 2.2, // potencia de la patada con la carga completa
};
export const BALL_PHYSICS = { radius: 10, bCoef: 0.5, invMass: 1, damping: 0.99 };
export const KICK_MARGIN = 4;

// Patada cargada: se mantiene para cargar y sale al soltar.
export const CHARGE_TICKS = 60;
// Tras soltar, el disparo sigue disponible estos ticks por si la pelota está llegando.
export const SHOT_TICKS = 8;

// Entrada de un jugador: 6 bits en un byte.
export const IN = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, KICK: 16, SPRINT: 32 };
export const IN_MASK = 63;

export const PHASE = {
  WAITING_PLAYERS: 0,
  KICKOFF_RESET: 1,
  KICKOFF_ACTIVE: 2,
  PLAYING: 3,
  GOAL_SCORED: 4,
  GAME_OVER: 5,
};
export const RESET_TICKS = 45;
export const GOAL_TICKS = 180;
export const OVER_TICKS = 300;
// Si quien saca no toca la pelota en este plazo, la barrera se levanta igual.
export const KICKOFF_TIMEOUT = 600;

export const EV = { KICK: 1, BOUNCE: 2, POST: 3, GOAL: 4, WHISTLE: 5, END: 6, OVERTIME: 7 };
