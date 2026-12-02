'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Canvas, type ThreeEvent } from '@react-three/fiber';
import { Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { TableShape, TableStatus } from '@gastro-qr/shared';

export interface SalonTable3D {
  id: string;
  codeToken?: string;
  number: string;
  zone: string;
  shape: TableShape | string;
  capacity: number;
  posX: number;
  posY: number;
  rotationY: number;
  status: TableStatus | string;
  publicColor?: 'GREEN' | 'YELLOW' | 'RED';
  publicLabel?: string;
}

interface Salon3DViewerProps {
  tables: SalonTable3D[];
  selectedTableId?: string | null;
  onSelectTable?: (table: SalonTable3D) => void;
  staffMode?: boolean;
}

const STAFF_COLORS: Record<string, string> = {
  AVAILABLE: '#3d6b35',
  RESERVED: '#d97706',
  OCCUPIED: '#b91c1c',
  PAYMENT_PENDING: '#1d4ed8',
  CLEANING: '#64748b',
  MERGED: '#7e22ce',
};

const PUBLIC_COLORS: Record<string, string> = {
  GREEN: '#3d6b35',
  YELLOW: '#d97706',
  RED: '#a63a14',
};

function getTableColor(table: SalonTable3D, staffMode: boolean): string {
  if (staffMode) return STAFF_COLORS[table.status] ?? '#a63a14';
  return PUBLIC_COLORS[table.publicColor ?? 'RED'] ?? '#a63a14';
}

function InstancedTableTops({
  tables,
  shape,
  staffMode,
  selectedTableId,
  onSelectTable,
}: {
  tables: SalonTable3D[];
  shape: 'SQUARE' | 'ROUND' | 'RECT';
  staffMode: boolean;
  selectedTableId?: string | null;
  onSelectTable?: (table: SalonTable3D) => void;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const statusRingRef = useRef<THREE.InstancedMesh>(null);
  const filtered = useMemo(
    () => tables.filter((t) => (t.shape || 'SQUARE') === shape),
    [tables, shape],
  );

  useEffect(() => {
    const mesh = meshRef.current;
    const ring = statusRingRef.current;
    if (!mesh || !ring || filtered.length === 0) return;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    filtered.forEach((t, idx) => {
      const isSelected = t.id === selectedTableId;
      dummy.position.set(t.posX, 0.74, t.posY);
      dummy.rotation.set(0, (t.rotationY * Math.PI) / 180, 0);
      const s = isSelected ? 1.09 : 1;
      dummy.scale.set(s, 1, s);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx, dummy.matrix);

      // Anillo/centro indicador de disponibilidad sobre la mesa
      dummy.position.set(t.posX, 0.81, t.posY);
      dummy.scale.set(isSelected ? 1.15 : 1, 1, isSelected ? 1.15 : 1);
      dummy.updateMatrix();
      ring.setMatrixAt(idx, dummy.matrix);

      color.set(getTableColor(t, staffMode));
      ring.setColorAt(idx, color);
    });

    mesh.instanceMatrix.needsUpdate = true;
    ring.instanceMatrix.needsUpdate = true;
    if (ring.instanceColor) ring.instanceColor.needsUpdate = true;
  }, [filtered, staffMode, selectedTableId]);

  if (filtered.length === 0) return null;

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.instanceId !== undefined && filtered[e.instanceId]) {
      onSelectTable?.(filtered[e.instanceId]);
    }
  };

  return (
    <group>
      <instancedMesh
        key={`tops-${shape}-${filtered.length}`}
        ref={meshRef}
        args={[undefined, undefined, filtered.length]}
        castShadow
        receiveShadow
        onClick={handleClick}
      >
        {shape === 'ROUND' ? (
          <cylinderGeometry args={[0.72, 0.7, 0.09, 28]} />
        ) : shape === 'RECT' ? (
          <boxGeometry args={[2.15, 0.09, 1.18]} />
        ) : (
          <boxGeometry args={[1.25, 0.09, 1.25]} />
        )}
        <meshStandardMaterial color="#8b5a2b" roughness={0.45} metalness={0.05} />
      </instancedMesh>

      <instancedMesh
        key={`rings-${shape}-${filtered.length}`}
        ref={statusRingRef}
        args={[undefined, undefined, filtered.length]}
        onClick={handleClick}
      >
        {shape === 'ROUND' ? (
          <cylinderGeometry args={[0.24, 0.24, 0.03, 20]} />
        ) : (
          <cylinderGeometry args={[0.22, 0.22, 0.03, 20]} />
        )}
        <meshStandardMaterial roughness={0.3} metalness={0.15} />
      </instancedMesh>
    </group>
  );
}

function InstancedPedestalsAndChairs({ tables }: { tables: SalonTable3D[] }) {
  const pedestalRef = useRef<THREE.InstancedMesh>(null);
  const chairRef = useRef<THREE.InstancedMesh>(null);

  const chairTransforms = useMemo(() => {
    const out: Array<{ x: number; z: number; rotY: number }> = [];
    for (const t of tables) {
      const count = Math.min(8, Math.max(2, t.capacity || 4));
      const rad = (t.rotationY * Math.PI) / 180;
      const rx = t.shape === 'RECT' ? 1.25 : 0.9;
      const rz = t.shape === 'RECT' ? 0.85 : 0.9;
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const lx = Math.cos(angle) * rx;
        const lz = Math.sin(angle) * rz;
        const wx = t.posX + lx * Math.cos(rad) - lz * Math.sin(rad);
        const wz = t.posY + lx * Math.sin(rad) + lz * Math.cos(rad);
        out.push({ x: wx, z: wz, rotY: rad - angle });
      }
    }
    return out;
  }, [tables]);

  useEffect(() => {
    const ped = pedestalRef.current;
    if (ped && tables.length > 0) {
      const dummy = new THREE.Object3D();
      tables.forEach((t, idx) => {
        dummy.position.set(t.posX, 0.36, t.posY);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        ped.setMatrixAt(idx, dummy.matrix);
      });
      ped.instanceMatrix.needsUpdate = true;
    }

    const ch = chairRef.current;
    if (ch && chairTransforms.length > 0) {
      const dummy = new THREE.Object3D();
      chairTransforms.forEach((c, idx) => {
        dummy.position.set(c.x, 0.44, c.z);
        dummy.rotation.set(0, c.rotY, 0);
        dummy.updateMatrix();
        ch.setMatrixAt(idx, dummy.matrix);
      });
      ch.instanceMatrix.needsUpdate = true;
    }
  }, [tables, chairTransforms]);

  return (
    <group>
      {tables.length > 0 && (
        <instancedMesh
          key={`ped-${tables.length}`}
          ref={pedestalRef}
          args={[undefined, undefined, tables.length]}
          castShadow
        >
          <cylinderGeometry args={[0.08, 0.24, 0.72, 12]} />
          <meshStandardMaterial color="#2b211a" metalness={0.5} roughness={0.4} />
        </instancedMesh>
      )}
      {chairTransforms.length > 0 && (
        <instancedMesh
          key={`chair-${chairTransforms.length}`}
          ref={chairRef}
          args={[undefined, undefined, chairTransforms.length]}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[0.42, 0.1, 0.42]} />
          <meshStandardMaterial color="#d6c5b3" roughness={0.7} />
        </instancedMesh>
      )}
    </group>
  );
}

function PottedPlant({ position }: { position: [number, number, number] }) {
  return (
    <group position={position}>
      <mesh position={[0, 0.28, 0]} castShadow>
        <cylinderGeometry args={[0.28, 0.2, 0.56, 12]} />
        <meshStandardMaterial color="#9a3412" roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.78, 0]} castShadow>
        <dodecahedronGeometry args={[0.42, 1]} />
        <meshStandardMaterial color="#3f6212" roughness={0.75} />
      </mesh>
    </group>
  );
}

export default function Salon3DViewer({
  tables,
  selectedTableId,
  onSelectTable,
  staffMode = false,
}: Salon3DViewerProps) {
  return (
    <div className="relative h-[490px] w-full overflow-hidden rounded-3xl border border-[#E8DFD3] bg-[#1C1612] shadow-xl">
      <Canvas shadows dpr={[1, 1.75]} camera={{ position: [0, 11.5, 13.5], fov: 42 }}>
        <color attach="background" args={['#1a1410']} />
        <fog attach="fog" args={['#1a1410', 22, 42]} />
        <ambientLight intensity={0.7} color="#fff7ed" />
        <directionalLight position={[9, 14, 7]} intensity={1.15} color="#fde68a" castShadow />
        <pointLight position={[-6.5, 3, -1]} intensity={2.2} color="#fb923c" distance={10} />
        <pointLight position={[1, 4, 5.5]} intensity={1.6} color="#fed7aa" distance={12} />

        {/* Salón Principal (Madera Cálida) */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -1]} receiveShadow>
          <planeGeometry args={[18, 9.5]} />
          <meshStandardMaterial color="#4a3323" roughness={0.78} />
        </mesh>

        {/* Terraza (Piedra natural) */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 5.8]} receiveShadow>
          <planeGeometry args={[18, 4.4]} />
          <meshStandardMaterial color="#6b6156" roughness={0.9} />
        </mesh>

        {/* Muros arquitectónicos bajos */}
        <mesh position={[0, 0.9, -5.8]} receiveShadow castShadow>
          <boxGeometry args={[18.2, 1.8, 0.25]} />
          <meshStandardMaterial color="#2b211b" roughness={0.85} />
        </mesh>

        {/* Barra de Coctelería con cubierta en roble y detalle dorado */}
        <group position={[-7.2, 0, -1]}>
          <mesh position={[0, 0.55, 0]} castShadow receiveShadow>
            <boxGeometry args={[1.35, 1.1, 5.4]} />
            <meshStandardMaterial color="#3b2314" roughness={0.6} />
          </mesh>
          <mesh position={[0.05, 1.12, 0]} castShadow>
            <boxGeometry args={[1.55, 0.08, 5.55]} />
            <meshStandardMaterial color="#d4a373" roughness={0.35} />
          </mesh>
        </group>

        {/* Plantas decorativas */}
        <PottedPlant position={[-8.1, 0, 3.6]} />
        <PottedPlant position={[8.1, 0, 3.6]} />
        <PottedPlant position={[8.1, 0, -4.8]} />
        <PottedPlant position={[-8.1, 0, 7.2]} />
        <PottedPlant position={[8.1, 0, 7.2]} />

        <InstancedPedestalsAndChairs tables={tables} />
        <InstancedTableTops
          tables={tables}
          shape="SQUARE"
          staffMode={staffMode}
          selectedTableId={selectedTableId}
          onSelectTable={onSelectTable}
        />
        <InstancedTableTops
          tables={tables}
          shape="ROUND"
          staffMode={staffMode}
          selectedTableId={selectedTableId}
          onSelectTable={onSelectTable}
        />
        <InstancedTableTops
          tables={tables}
          shape="RECT"
          staffMode={staffMode}
          selectedTableId={selectedTableId}
          onSelectTable={onSelectTable}
        />

        {tables.map((t) => (
          <Html
            key={t.id}
            position={[t.posX, 1.18, t.posY]}
            center
            distanceFactor={14}
            style={{ pointerEvents: 'none' }}
          >
            <div
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide shadow-md transition ${
                t.id === selectedTableId
                  ? 'bg-[#D97706] text-white ring-2 ring-[#FEF3C7]'
                  : 'bg-[#1C1612]/90 text-[#FAF6F0] border border-white/15'
              }`}
            >
              {t.number} · {t.capacity}p
            </div>
          </Html>
        ))}

        <OrbitControls
          makeDefault
          minPolarAngle={0.25}
          maxPolarAngle={Math.PI / 2.25}
          minDistance={6}
          maxDistance={23}
        />
      </Canvas>

      <div className="pointer-events-none absolute top-3 left-3 rounded-full bg-[#1C1612]/80 px-3 py-1 text-[11px] font-medium text-[#F5EFE6] backdrop-blur border border-white/10">
        Arrastra para girar · Toca cualquier mesa
      </div>

      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-3 rounded-2xl bg-[#1C1612]/85 px-3.5 py-2 text-xs text-[#FAF6F0] backdrop-blur border border-white/10">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#3d6b35]" /> Libre
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#d97706]" /> Reservada
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#a63a14]" /> Ocupada
        </span>
        {staffMode && (
          <>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#1d4ed8]" /> Esperando Pago
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#64748b]" /> Por Limpiar
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[#7e22ce]" /> Unida
            </span>
          </>
        )}
      </div>
    </div>
  );
}
