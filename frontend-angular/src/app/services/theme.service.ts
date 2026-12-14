import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export type ListDensity = 'compact' | 'comfortable';

const DENSITY_STORAGE_KEY = 'mail_explorer_density';

@Injectable({
  providedIn: 'root',
})
export class ThemeService {
  private densitySubject = new BehaviorSubject<ListDensity>(this.readStoredDensity());
  public density$ = this.densitySubject.asObservable();

  setDensity(density: ListDensity): void {
    this.densitySubject.next(density);
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, density);
    } catch {
      // ignore storage errors
    }
  }

  getDensity(): ListDensity {
    return this.densitySubject.value;
  }

  toggleDensity(): void {
    this.setDensity(this.densitySubject.value === 'compact' ? 'comfortable' : 'compact');
  }

  private readStoredDensity(): ListDensity {
    try {
      const saved = localStorage.getItem(DENSITY_STORAGE_KEY);
      if (saved === 'compact' || saved === 'comfortable') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'comfortable';
  }
}
