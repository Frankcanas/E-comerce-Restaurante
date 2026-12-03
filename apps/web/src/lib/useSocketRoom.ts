'use client';

import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getWsUrl } from './api';

export function useSocketRoom(params: {
  restaurantId: string;
  branchId: string;
  channel: 'reception' | 'kds' | 'waiters' | 'public_map' | 'session';
  station?: string;
  sessionId?: string | null;
  token?: string | null;
  enabled?: boolean;
  onFallbackPoll?: () => void;
}) {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [disconnectedSeconds, setDisconnectedSeconds] = useState(0);
  const pollRef = useRef(params.onFallbackPoll);
  pollRef.current = params.onFallbackPoll;

  useEffect(() => {
    if (params.enabled === false) return;
    if (params.channel === 'session' && !params.sessionId) return;
    if (params.channel !== 'public_map' && !params.token) return;

    const s = io(getWsUrl(), {
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionDelay: 1500,
      auth: params.token ? { token: params.token } : undefined,
    });

    const join = () => {
      s.emit('room:join', {
        restaurantId: params.restaurantId,
        branchId: params.branchId,
        channel: params.channel,
        station: params.station,
        sessionId: params.sessionId ?? undefined,
        token: params.token ?? undefined,
      });
    };

    s.on('connect', () => {
      setConnected(true);
      setDisconnectedSeconds(0);
      join();
    });

    s.on('disconnect', () => {
      setConnected(false);
    });

    s.on('connect_error', () => {
      setConnected(false);
    });

    setSocket(s);

    return () => {
      s.disconnect();
      setSocket(null);
    };
  }, [
    params.restaurantId,
    params.branchId,
    params.channel,
    params.station,
    params.sessionId,
    params.token,
    params.enabled,
  ]);

  useEffect(() => {
    if (connected || params.enabled === false) {
      setDisconnectedSeconds(0);
      return;
    }
    const timer = setInterval(() => {
      setDisconnectedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [connected, params.enabled]);

  // Respaldo automático HTTP polling cada 4s si WebSocket no conecta (ej. firewall en celular)
  useEffect(() => {
    if (connected || params.enabled === false) return;
    const poll = setInterval(() => {
      pollRef.current?.();
    }, 4000);
    return () => clearInterval(poll);
  }, [connected, params.enabled]);

  return { socket, connected, disconnectedSeconds };
}
