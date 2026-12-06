// Servidor MCP por stdio con 6 herramientas de solo lectura y puente por socket local.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodTypeAny } from 'zod';
import { getDataDir, getSocketPath, getTokenPath, type BridgeResponse } from './host.js';
import { appendAuditLog } from './log.js';

export const NO_SOCKET_ERROR =
  'Abre SIASE en tu navegador con la extensión activa y el MCP habilitado en ajustes';

export const ALL_TOOLS = [
  'get_next_class',
  'get_schedule',
  'get_notices',
  'get_nexus_courses',
  'get_nexus_activities',
  'get_nexus_activity_detail',
  'get_kardex_summary',
  'get_grades',
  'get_nexus_grades',
  'what_if_average'
] as const;

export type ToolName = (typeof ALL_TOOLS)[number];
export const DEFAULT_ENABLED_TOOLS: readonly ToolName[] = [
  'get_next_class',
  'get_schedule',
  'get_notices',
  'get_nexus_courses',
  'get_nexus_activities',
  'get_nexus_activity_detail'
];

interface ToolSpec {
  name: ToolName;
  description: string;
  schema: ZodTypeAny;
  inputSchema: Record<string, unknown>;
  defaultEnabled: boolean;
}

const DAYS = ['lun', 'mar', 'mie', 'jue', 'vie', 'sab'] as const;
const EMPTY_OBJ_SCHEMA = { type: 'object', properties: {}, additionalProperties: false };

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'get_next_class',
    description:
      'Regresa tu siguiente clase del día en SIASE: materia, hora inicio/fin, aula, grupo y minutos que faltan, o null si no quedan clases.',
    schema: z.object({}).strict(),
    inputSchema: EMPTY_OBJ_SCHEMA,
    defaultEnabled: true
  },
  {
    name: 'get_schedule',
    description:
      'Regresa las clases de tu horario de SIASE para un día ("lun" a "sab") o de toda la semana si omites el día.',
    schema: z.object({ day: z.enum(DAYS).optional() }).strict(),
    inputSchema: { type: 'object', properties: { day: { type: 'string', enum: [...DAYS] } }, additionalProperties: false },
    defaultEnabled: true
  },
  {
    name: 'get_notices',
    description:
      'Regresa avisos oficiales de SIASE con título, fecha y si son importantes (límite de 1 a 20, por defecto 5).',
    schema: z.object({ limit: z.number().int().min(1).max(20).default(5) }).strict(),
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 } }, additionalProperties: false },
    defaultEnabled: true
  },
  {
    name: 'get_nexus_courses',
    description:
      'Regresa tus cursos activos en Nexus (UANL): id, nombre, modalidad y fechas de inicio y fin.',
    schema: z.object({}).strict(),
    inputSchema: EMPTY_OBJ_SCHEMA,
    defaultEnabled: true
  },
  {
    name: 'get_nexus_activities',
    description:
      'Regresa actividades, evidencias, PIAs y exámenes de Nexus con fecha límite, ponderación y estatus de entrega (sin calificaciones).',
    schema: z.object({
      courseId: z.number().int().positive().optional(),
      status: z.enum(['pending', 'submitted', 'all']).default('pending'),
      upcomingDays: z.number().int().min(1).max(90).optional()
    }).strict(),
    inputSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'integer', minimum: 1 },
        status: { type: 'string', enum: ['pending', 'submitted', 'all'], default: 'pending' },
        upcomingDays: { type: 'integer', minimum: 1, maximum: 90 }
      },
      additionalProperties: false
    },
    defaultEnabled: true
  },
  {
    name: 'get_nexus_activity_detail',
    description:
      'Regresa el detalle completo y las instrucciones oficiales en texto de una actividad, evidencia o PIA de Nexus.',
    schema: z.object({
      activityId: z.number().int().positive(),
      courseId: z.number().int().positive().optional()
    }).strict(),
    inputSchema: {
      type: 'object',
      required: ['activityId'],
      properties: {
        activityId: { type: 'integer', minimum: 1 },
        courseId: { type: 'integer', minimum: 1 }
      },
      additionalProperties: false
    },
    defaultEnabled: true
  },
  {
    name: 'get_kardex_summary',
    description:
      'Regresa el resumen de tu kardex de SIASE: créditos aprobados/totales, promedio, semestre actual y conteos de aprobadas, reprobadas y pendientes.',
    schema: z.object({}).strict(),
    inputSchema: EMPTY_OBJ_SCHEMA,
    defaultEnabled: false
  },
  {
    name: 'get_grades',
    description:
      'Regresa tus materias con calificación y oportunidad de SIASE, opcionalmente filtradas por número de semestre.',
    schema: z.object({ semester: z.number().int().min(1).max(20).optional() }).strict(),
    inputSchema: { type: 'object', properties: { semester: { type: 'integer', minimum: 1, maximum: 20 } }, additionalProperties: false },
    defaultEnabled: false
  },
  {
    name: 'get_nexus_grades',
    description:
      'Regresa las calificaciones y ponderaciones de tus evidencias, PIAs y exámenes evaluados en Nexus, opcionalmente filtradas por curso.',
    schema: z.object({ courseId: z.number().int().positive().optional() }).strict(),
    inputSchema: { type: 'object', properties: { courseId: { type: 'integer', minimum: 1 } }, additionalProperties: false },
    defaultEnabled: false
  },
  {
    name: 'what_if_average',
    description:
      'Calcula localmente el promedio proyectado con calificaciones hipotéticas (0..100); si get_kardex_summary está activo y sincronizado, proyecta sobre tu promedio acumulado.',
    schema: z.object({
      grades: z.array(z.object({ subject: z.string().trim().min(1), grade: z.number().min(0).max(100) }).strict()).min(1)
    }).strict(),
    inputSchema: {
      type: 'object',
      required: ['grades'],
      properties: {
        grades: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['subject', 'grade'],
            properties: { subject: { type: 'string', minLength: 1 }, grade: { type: 'number', minimum: 0, maximum: 100 } },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    defaultEnabled: false
  }
];

export interface SiaseConfig {
  enabledTools: ToolName[];
}

export const getConfigPath = (homeDir = os.homedir()): string => path.join(getDataDir(homeDir), 'config.json');

export function loadConfig(homeDir = os.homedir()): SiaseConfig {
  const filePath = getConfigPath(homeDir);
  if (!fs.existsSync(filePath)) return { enabledTools: [...DEFAULT_ENABLED_TOOLS] };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { enabledTools?: unknown };
    if (!Array.isArray(parsed.enabledTools)) return { enabledTools: [...DEFAULT_ENABLED_TOOLS] };
    const valid = parsed.enabledTools.filter((t): t is ToolName => (ALL_TOOLS as readonly string[]).includes(String(t)));
    return { enabledTools: [...new Set(valid)] };
  } catch {
    return { enabledTools: [...DEFAULT_ENABLED_TOOLS] };
  }
}

export function setToolEnabled(tool: ToolName, enabled: boolean, homeDir = os.homedir()): SiaseConfig {
  const set = new Set<ToolName>(loadConfig(homeDir).enabledTools);
  if (enabled) set.add(tool);
  else set.delete(tool);
  const next: SiaseConfig = { enabledTools: ALL_TOOLS.filter((t) => set.has(t)) };
  const filePath = getConfigPath(homeDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return next;
}

export interface WhatIfResult {
  projectedAverage: number;
  gradesAverage: number;
  addedCount: number;
  currentAverage: number | null;
  approvedCount: number;
  basedOnKardex: boolean;
}

export function computeWhatIfAverage(
  grades: Array<{ subject: string; grade: number }>,
  kardex?: { average?: number | null; approvedCount?: number | null }
): WhatIfResult {
  const sum = grades.reduce((acc, item) => acc + item.grade, 0);
  const gradesAverage = Math.round((sum / grades.length) * 100) / 100;
  const hasKardex =
    typeof kardex?.average === 'number' &&
    Number.isFinite(kardex.average) &&
    typeof kardex?.approvedCount === 'number' &&
    kardex.approvedCount > 0;
  if (!hasKardex) {
    return { projectedAverage: gradesAverage, gradesAverage, addedCount: grades.length, currentAverage: null, approvedCount: 0, basedOnKardex: false };
  }
  const approvedCount = kardex.approvedCount as number;
  const currentAverage = kardex.average as number;
  const projectedAverage = Math.round(((currentAverage * approvedCount + sum) / (approvedCount + grades.length)) * 100) / 100;
  return { projectedAverage, gradesAverage, addedCount: grades.length, currentAverage, approvedCount, basedOnKardex: true };
}

export interface ServerOptions {
  homeDir?: string;
  socketPath?: string;
  tokenPath?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

// Reenvía una llamada autenticada con token al host nativo por el socket local.
export async function callBridge(
  tool: string,
  args: Record<string, unknown>,
  options: ServerOptions = {}
): Promise<BridgeResponse> {
  const homeDir = options.homeDir ?? os.homedir();
  const socketPath = options.socketPath ?? getSocketPath(homeDir, options.platform);
  const tokenPath = options.tokenPath ?? getTokenPath(homeDir);
  if (!fs.existsSync(tokenPath)) return { id: '', ok: false, error: NO_SOCKET_ERROR };

  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    let settled = false;
    const done = (resp: BridgeResponse): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(resp);
    };
    const client = net.createConnection(socketPath, () => {
      client.write(`${JSON.stringify({ token, id, tool, args })}\n`);
    });
    const timer = setTimeout(() => {
      client.destroy();
      done({ id, ok: false, error: 'Tiempo de espera agotado al consultar SIASE' });
    }, options.timeoutMs ?? 15_000);
    let raw = '';
    client.on('data', (chunk) => { raw += chunk.toString('utf8'); });
    client.on('end', () => {
      try { done(JSON.parse(raw.trim()) as BridgeResponse); } catch { done({ id, ok: false, error: NO_SOCKET_ERROR }); }
    });
    client.on('error', () => done({ id, ok: false, error: NO_SOCKET_ERROR }));
  });
}

export function createMcpServer(options: ServerOptions = {}): Server {
  const homeDir = options.homeDir ?? os.homedir();
  const server = new Server({ name: 'siase-mcp', version: '0.1.0' }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const enabled = new Set(loadConfig(homeDir).enabledTools);
    return {
      tools: TOOL_SPECS.filter((t) => enabled.has(t.name)).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { readOnlyHint: true }
      }))
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const start = Date.now();
    const toolName = request.params.name;
    const rawArgs = (request.params.arguments ?? {}) as Record<string, unknown>;
    const spec = TOOL_SPECS.find((t) => t.name === toolName);
    const enabled = new Set(loadConfig(homeDir).enabledTools);

    const finish = (ok: boolean, payload: unknown) => {
      try { appendAuditLog({ tool: toolName, args_keys: Object.keys(rawArgs), ok, ms: Date.now() - start }, homeDir); } catch { /* noop */ }
      return {
        isError: !ok,
        content: [{ type: 'text' as const, text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }]
      };
    };

    if (!spec) return finish(false, `Herramienta desconocida: ${toolName}`);
    if (!enabled.has(spec.name)) {
      return finish(false, `La herramienta "${spec.name}" está desactivada. Actívala con: npx siase-mcp enable ${spec.name}`);
    }
    const parsed = spec.schema.safeParse(rawArgs);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      return finish(false, `Argumentos inválidos: ${detail}`);
    }
    if (spec.name === 'what_if_average') {
      const { grades } = parsed.data as { grades: Array<{ subject: string; grade: number }> };
      let kardex: { average?: number | null; approvedCount?: number | null } | undefined;
      if (enabled.has('get_kardex_summary')) {
        const res = await callBridge('get_kardex_summary', {}, options);
        if (res.ok && res.data && typeof res.data === 'object') {
          kardex = res.data as { average?: number | null; approvedCount?: number | null };
        }
      }
      return finish(true, computeWhatIfAverage(grades, kardex));
    }
    const response = await callBridge(spec.name, parsed.data as Record<string, unknown>, options);
    return response.ok ? finish(true, response.data ?? null) : finish(false, response.error ?? NO_SOCKET_ERROR);
  });

  return server;
}

export async function runServer(options: ServerOptions = {}): Promise<void> {
  const server = createMcpServer(options);
  await server.connect(new StdioServerTransport());
}
