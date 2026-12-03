import type { Request } from 'express';
import type { Role } from '@qaforge/shared';

export interface Principal {
  /** USER = browser session; API_TOKEN = personal access token acting as its owner */
  type: 'USER' | 'API_TOKEN';
  userId: string;
  email: string;
  name: string;
  sessionId: string;
  /** Set for API tokens: the one organization the token works in, and what it may do */
  token?: { id: string; organizationId: string; scope: 'READ' | 'WRITE' };
}

export interface ResolvedMembership {
  organizationId: string;
  role: Role;
  /** Set when the route was scoped by :projectId. */
  projectId?: string;
}

export interface AuthedRequest extends Request {
  principal?: Principal;
  membership?: ResolvedMembership;
}
