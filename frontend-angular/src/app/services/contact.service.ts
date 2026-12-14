import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { ContactListResponse, ContactMutationResponse } from '../interfaces/contact.interface';

@Injectable({
  providedIn: 'root',
})
export class ContactService {
  private http = inject(HttpClient);
  private baseUrl = `${environment.apiUrl}/api/contacts`;

  getContacts(query?: string, limit = 200): Observable<ContactListResponse> {
    let params = new HttpParams().set('limit', String(limit));
    if (query && query.trim()) {
      params = params.set('q', query.trim());
    }
    return this.http.get<ContactListResponse>(this.baseUrl, { params });
  }

  createContact(email: string, name?: string): Observable<ContactMutationResponse> {
    return this.http.post<ContactMutationResponse>(this.baseUrl, { email, name: name || '' });
  }

  updateContact(id: number, email: string, name?: string): Observable<ContactMutationResponse> {
    return this.http.put<ContactMutationResponse>(`${this.baseUrl}/${id}`, {
      email,
      name: name || '',
    });
  }

  deleteContact(id: number): Observable<ContactMutationResponse> {
    return this.http.delete<ContactMutationResponse>(`${this.baseUrl}/${id}`);
  }
}
