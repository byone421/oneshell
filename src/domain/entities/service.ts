export interface ServiceUnit {
  name: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export type ServiceAction = 'start' | 'stop' | 'restart';

export interface ServiceGateway {
  list(sessionId: string): Promise<ServiceUnit[]>;
  act(sessionId: string, action: ServiceAction, service: string): Promise<void>;
  logs(sessionId: string, service: string): Promise<string>;
}
