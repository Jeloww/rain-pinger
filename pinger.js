const { io } = require('socket.io-client');

const COOKIES =
  process.env.SESSION_COOKIES ||
  'connect.sid=s%3As6uAM0PlY0YHu71ikQ7EnpNl-ALWPab-.Aa2PRL6DmHGrLh2XfqyxT5IxX%2BWeWmEQ7fvDKfJEEu8; isAuthenticated=true; cf_clearance=ClOD6GZUj2idNPb0ezp1UfCsYwnkBj6-78Fw--y3wdPJVKWfmFAUOD0cwj9oCehdhB5wifq7bMaUilJjwftp9YIQ_v1JQbqPoGJc9dFZYVO8MsUdoB7I8yCib9krbzsr7MgDfHOj9zCHkjpQRQuK-MzmmU5EaATUglxqJ5eeOHFB3S6IhDxhW8DOif-k0RtNLYNFxbtRHUFaJ5xJ8bJdxfGckN1gDyBHMK_OvYnwY5ac5vGEiLgQgBmT7vcS9G64aKQo25iFxOf7mLCPEDtYanAhF6rw0PoMgmDVQ1QKrxEuHXCbj115WB0oSCtknw';

const PING_EVERY_SECONDS = 10;
const RAIN_DURATION_SECONDS = 120;
const FINAL_WARNING_SECONDS = 15;

let activePoolId = null;
let latestTotal = null;
let pingTimer = null;

function startRainTimer({ rainPoolId, rainPoolEndTime }) {
  if (rainPoolId !== undefined && rainPoolId !== null) {
    activePoolId = rainPoolId;
  }

  const parsed = rainPoolEndTime ? new Date(rainPoolEndTime) : null;
  const end =
    parsed && !Number.isNaN(parsed.getTime())
      ? parsed
      : new Date(Date.now() + RAIN_DURATION_SECONDS * 1000);

  if (pingTimer) clearInterval(pingTimer);
  let warned = false;

  const ping = () => {
    const secondsLeft = Math.round((end.getTime() - Date.now()) / 1000);

    if (secondsLeft <= 0) {
      console.log('Rain ended.');
      clearInterval(pingTimer);
      pingTimer = null;
      return;
    }

    if (secondsLeft <= FINAL_WARNING_SECONDS && !warned) {
      warned = true;
      console.log(`\u0007\u0007 LAST CALL: ${secondsLeft}s left`);
      return;
    }

    const poolText = latestTotal !== null ? `~${latestTotal} in pool` : 'pool total pending';
    console.log(
      `\u0007RAIN LIVE! Pool ${activePoolId ?? 'unknown'}, ${poolText}, ${secondsLeft}s left`
    );
  };

  ping();
  pingTimer = setInterval(ping, PING_EVERY_SECONDS * 1000);
}

let socket = null;
let delay = 1000;
let retryTimer = null;

function scheduleReconnect() {
  if (retryTimer) return;
  if (socket) {
    socket.removeAllListeners();
    socket.io.removeAllListeners();
    socket.close();
    socket = null;
  }
  console.log(`retrying in ${delay / 1000}s`);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
  delay = Math.min(delay * 2, 60000);
}

function connect() {
  socket = io('https://ws.skinrave.gg/ws', {
    path: '/ws/',
    transports: ['websocket'],
    extraHeaders: {
      Cookie: COOKIES,
      Origin: 'https://skinrave.gg',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 OPR/140.0.0.0',
    },
    reconnection: false, // we handle reconnects ourselves, forever
  });


  socket.on('connect', () => {
    console.log('connected');
    delay = 1000;
    socket.emit('WS_SUBSCRIBE', {
      room: 'RAIN',
      modifiers: [],
      currencyType: 'TOKEN',
    });
  });

  socket.on('connect_error', (e) => {
    console.log('error:', e.message);
    console.log('details:', e.description?.message || e.description);
    console.log('status:', e.context?.statusCode || e.context?.status || 'n/a');
    scheduleReconnect();
  });

  socket.on('disconnect', (reason) => {
    console.log('DISCONNECTED:', reason);
    scheduleReconnect();
  });

  socket.io.on('packet', (packet) => {
    console.log('PACKET:', packet.type, packet.nsp, JSON.stringify(packet.data));
  });

  socket.io.engine.on('open', () => {
    console.log('ENGINE: transport open');
  });

  socket.io.engine.on('packet', (type, data) => {
    console.log('ENGINE PACKET:', type, data ?? '');
  });

  socket.io.engine.on('close', (reason, description) => {
    console.log('ENGINE CLOSE:', reason, description?.message || description || '');
  });

  socket.onAny((eventName, ...args) => {
    console.log('EVENT:', eventName, JSON.stringify(args));
  });

  socket.on('DOMAIN_RAIN_UPDATE_EVENT', (data) => {
    if (data?.rainPoolId !== undefined && data?.rainPoolId !== null) {
      activePoolId = data.rainPoolId;
    }

    if (typeof data?.totalAmount === 'number') {
      latestTotal = data.totalAmount;
      console.log(`Pool ${activePoolId ?? 'unknown'} total: ${latestTotal}`);
    }
  });

  socket.on('DOMAIN_RAIN_OPEN_EVENT', (data) => {
    latestTotal = null;
    startRainTimer(data || {});
  });
}

connect();
