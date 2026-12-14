import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable, throwError } from 'rxjs';
import { catchError, map, tap } from 'rxjs/operators';
import { environment } from '../../environments/environment';

export interface ImapServerConfig {
  id: number;
  name: string;
  host: string;
  port: number;
  user: string;
  password?: string; // From API response
  pass?: string; // For API request
  secure: number; // 0/1
  isDefault?: number; // 0/1
  is_default?: number; // From API response

  // SMTP Configuration
  smtp_host?: string;
  smtp_port?: number;
  smtp_user?: string;
  smtp_password?: string;
  smtp_pass?: string; // For API request
  smtp_secure?: number; // 0/1
  mailboxes?: string[]; // Array of selected mailboxes
}

interface ApiResponse {
  success: boolean;
  count?: number;
  servers?: ImapServerConfig[];
  message?: string;
}

@Injectable({
  providedIn: 'root'
})
export class ImapServerService {
  private http = inject(HttpClient);
  private serversSubject = new BehaviorSubject<ImapServerConfig[]>([]);
  public servers$ = this.serversSubject.asObservable();

  private apiUrl = `${environment.apiUrl}/api/config/settings`;

  constructor() {
    // Load servers on initialization
    this.loadServers().subscribe();
  }

  /**
   * Load all servers from backend API
   */
  loadServers(): Observable<ImapServerConfig[]> {
    return this.http.get<ApiResponse>(this.apiUrl).pipe(
      map(response => {
        if (response.success && response.servers) {
          // Map API response fields to client fields
          const servers = response.servers.map(server => ({
            ...server,
            pass: server.password, // Map password to pass
            secure: server.secure ? 1 : 0, // Ensure number (0/1)
            isDefault: server.is_default ? 1 : 0, // Map is_default to isDefault (handles 1, true, etc)

            // Map SMTP fields
            smtp_pass: server.smtp_password,
            smtp_secure: server.smtp_secure ? 1 : 0
          }));

          // Sort servers: default server first
          return this.sortServersByDefault(servers);
        }
        return [];
      }),
      tap(servers => this.serversSubject.next(servers)),
      catchError(error => {
        console.error('Error loading servers:', error);
        this.serversSubject.next([]);
        return throwError(() => new Error('Failed to load servers'));
      })
    );
  }

  /**
   * Get current servers from local state
   */
  getServers(): ImapServerConfig[] {
    return this.serversSubject.value;
  }

  /**
   * Get a specific server by ID
   */
  getServer(id: number): ImapServerConfig | undefined {
    return this.serversSubject.value.find(s => s.id === id);
  }

  /**
   * Get the default server (first in sorted list)
   */
  getDefaultServer(): ImapServerConfig | undefined {
    const servers = this.serversSubject.value;
    return servers.find(s => s.isDefault) || servers[0];
  }

  /**
   * Get the name of the default server
   */
  getDefaultServerName(): string | null {
    const defaultServer = this.getDefaultServer();
    return defaultServer ? defaultServer.name : null;
  }

  /**
   * Add a new server
   */
  addServer(server: Omit<ImapServerConfig, 'id'>): Observable<ApiResponse> {
    const body = {
      name: server.name,
      host: server.host,
      port: server.port,
      user: server.user,
      password: server.pass || server.password, // API expects 'password'
      secure: Number(server.secure), // API expects number (0/1)
      is_default: Number(server.isDefault), // API expects number (0/1)

      // SMTP Fields
      smtp_host: server.smtp_host,
      smtp_port: server.smtp_port,
      smtp_user: server.smtp_user,
      smtp_password: server.smtp_pass || server.smtp_password,
      smtp_secure: Number(server.smtp_secure) // API expects number (0/1)
    };

    return this.http.post<ApiResponse>(this.apiUrl, body).pipe(
      tap(() => {
        // Reload servers after successful add
        this.loadServers().subscribe();
      }),
      catchError(error => {
        console.error('Error adding server:', error);
        return throwError(() => new Error('Failed to add server'));
      })
    );
  }

  /**
   * Update an existing server
   */
  updateServer(id: number, updates: Partial<ImapServerConfig>, selectedMailboxes?: string[]): Observable<ApiResponse> {
    const server = this.getServer(id);
    if (!server) {
      return throwError(() => new Error('Server not found'));
    }

    // Use stored password if not provided or empty (API now returns password)
    const body = {
      id: server.id, // Include ID for update
      name: updates.name ?? server.name,
      host: updates.host ?? server.host,
      port: updates.port ?? server.port,
      user: updates.user ?? server.user,
      password: (updates.pass && updates.pass.trim() !== '') ? updates.pass : server.pass, // API expects 'password'
      secure: updates.secure !== undefined ? Number(updates.secure) : (server.secure ?? 0), // Ensure number (0/1)
      is_default: (updates.isDefault !== undefined ? Number(updates.isDefault) : server.isDefault ?? 0), // Ensure number (0/1)

      // SMTP Fields
      smtp_host: updates.smtp_host ?? server.smtp_host,
      smtp_port: updates.smtp_port ?? server.smtp_port,
      smtp_user: updates.smtp_user ?? server.smtp_user,
      smtp_password: (updates.smtp_pass && updates.smtp_pass.trim() !== '') ? updates.smtp_pass : server.smtp_pass,
      smtp_secure: updates.smtp_secure !== undefined ? Number(updates.smtp_secure) : (server.smtp_secure ?? 0), // Ensure number (0/1)
      mailboxes: selectedMailboxes // Optional array of mailboxes to sync
    };

    return this.http.post<ApiResponse>(this.apiUrl, body).pipe(
      tap(() => {
        // Reload servers after successful update
        this.loadServers().subscribe();
      }),
      catchError(error => {
        console.error('Error updating server:', error);
        return throwError(() => new Error('Failed to update server'));
      })
    );
  }

  /**
   * Delete a server by name
   */
  deleteServer(name: string): Observable<ApiResponse> {
    const url = `${this.apiUrl}/${name}`;

    return this.http.delete<ApiResponse>(url).pipe(
      tap(() => {
        // Reload servers after successful delete
        this.loadServers().subscribe();
      }),
      catchError(error => {
        console.error('Error deleting server:', error);
        return throwError(() => new Error('Failed to delete server'));
      })
    );
  }

  /**
   * Sort servers with default server first
   */
  private sortServersByDefault(servers: ImapServerConfig[]): ImapServerConfig[] {
    return [...servers].sort((a, b) => {
      if (a.isDefault && !b.isDefault) return -1;
      if (!a.isDefault && b.isDefault) return 1;
      return 0;
    });
  }
}
