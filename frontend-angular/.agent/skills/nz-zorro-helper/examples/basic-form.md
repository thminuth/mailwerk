# Basic Form Example

Below is a standard standalone component implementing a login/email form with validation using NG-ZORRO.

```ts
import { Component, inject } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { NzFormModule } from 'ng-zorro-antd/form';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox';

@Component({
  selector: 'app-basic-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    NzFormModule,
    NzInputModule,
    NzButtonModule,
    NzCheckboxModule
  ],
  template: `
    <form nz-form [formGroup]="validateForm" (ngSubmit)="submitForm()">
      <nz-form-item>
        <nz-form-label [nzSpan]="6" nzRequired nzFor="email">E-Mail</nz-form-label>
        <nz-form-control [nzSpan]="14" nzErrorTip="Please input a valid email address!">
          <input nz-input formControlName="email" id="email" type="email" placeholder="email@example.com" />
        </nz-form-control>
      </nz-form-item>

      <nz-form-item>
        <nz-form-label [nzSpan]="6" nzRequired nzFor="subject">Subject</nz-form-label>
        <nz-form-control [nzSpan]="14" nzErrorTip="Subject is required!">
          <input nz-input formControlName="subject" id="subject" placeholder="Enter subject" />
        </nz-form-control>
      </nz-form-item>

      <nz-form-item>
        <nz-form-control [nzOffset]="6" [nzSpan]="14">
          <button nz-button nzType="primary" [disabled]="!validateForm.valid">Send</button>
        </nz-form-control>
      </nz-form-item>
    </form>
  `
})
export class BasicFormComponent {
  private fb = inject(FormBuilder);
  
  validateForm: FormGroup = this.fb.group({
    email: ['', [Validators.required, Validators.email]],
    subject: ['', [Validators.required]]
  });

  submitForm(): void {
    if (this.validateForm.valid) {
      console.log('submit', this.validateForm.value);
    }
  }
}
```
