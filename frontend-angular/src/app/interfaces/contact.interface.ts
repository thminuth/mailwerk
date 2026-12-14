export interface Contact {
  id: number;
  email: string;
  name: string;
  source: 'manual' | 'received' | 'sent' | string;
  use_count: number;
  last_used_at: string;
}

export interface ContactListResponse {
  success: boolean;
  count: number;
  contacts: Contact[];
}

export interface ContactMutationResponse {
  success: boolean;
  contact?: Contact;
  message?: string;
}
