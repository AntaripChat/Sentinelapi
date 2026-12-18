/**
 * Everything the rules may look at. Every part is optional: a rule whose evidence is missing
 * reports "cannot tell" instead of "fine".
 */
export interface Evidence {
  environment: 'DEVELOPMENT' | 'STAGING' | 'PRODUCTION';
  posture?: Posture;
  spec?: SpecSummary;
  /** Endpoints that received traffic in the last 7 days. */
  traffic?: TrafficEndpoint[];
  safeChecks?: SafeChecks;
}

/** What the SDK observed inside the app. Only names, flags and counts; never values. */
export interface Posture {
  routes: PostureRoute[];
  /** Fastify plugins found by name, such as "@fastify/rate-limit". */
  plugins: string[];
  responses: {
    /** How many responses were looked at. */
    sampled: number;
    httpsRequests: number;
    httpRequests: number;
    /** Responses that carried each header, by lower-case name. */
    headerCounts: Record<string, number>;
    hstsMaxAgeMin: number | null;
    serverHeaderHasVersion: boolean;
    cors: { wildcard: boolean; credentials: boolean; echoedOrigins: number };
    cookies: {
      total: number;
      withoutSecure: number;
      withoutHttpOnly: number;
      withoutSameSite: number;
    };
    status429: number;
  };
}

export interface PostureRoute {
  method: string;
  url: string;
  hasBodySchema: boolean;
  hasQuerySchema: boolean;
  /** Successful answers to requests that carried no credential at all. */
  anonymousSuccess: boolean;
}

export interface SpecSummary {
  operations: SpecOperation[];
  securitySchemes: {
    name: string;
    type: string;
    scheme?: string;
    in?: string;
    implicitFlow?: boolean;
  }[];
}

export interface SpecOperation {
  method: string;
  /** In the style of the route table: "/users/:id". */
  path: string;
  hasSecurity: boolean;
  /** Declared public on purpose with "security: []", as a login operation must be. */
  explicitlyPublic?: boolean;
  requestBody: 'none' | 'without-schema' | 'with-schema';
}

export interface TrafficEndpoint {
  method: string;
  route: string;
  requests: number;
  rateLimited: number;
}

/** Answers to the at most five harmless requests of a scan. */
export interface SafeChecks {
  baseUrl: string;
  health?: CheckResponse;
  notFound?: CheckResponse;
  preflight?: CheckResponse & { testOrigin: string };
  plainHttp?: CheckResponse;
  docs?: CheckResponse & { path: string };
}

export interface CheckResponse {
  status: number;
  headers: Record<string, string>;
  /** First 64 KB at most. */
  body: string;
}
