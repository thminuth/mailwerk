# Basic Table Example

Below is a standalone component rendering an email list table with selection support.

```ts
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { NzTableModule } from 'ng-zorro-antd/table';
import { NzDividerModule } from 'ng-zorro-antd/divider';
import { NzTagModule } from 'ng-zorro-antd/tag';
import { CommonModule } from '@angular/common';

interface EmailItem {
  id: string;
  sender: string;
  subject: string;
  date: string;
  read: boolean;
}

@Component({
  selector: 'app-email-table',
  standalone: true,
  imports: [CommonModule, NzTableModule, NzDividerModule, NzTagModule],
  template: `
    <nz-table #basicTable [nzData]="emails" nzTableLayout="fixed">
      <thead>
        <tr>
          <th nzWidth="60px">Status</th>
          <th>Sender</th>
          <th>Subject</th>
          <th>Date</th>
          <th nzWidth="120px">Action</th>
        </tr>
      </thead>
      <tbody>
        @for (data of basicTable.data; track data.id) {
          <tr>
            <td>
              @if (!data.read) {
                <nz-tag nzColor="blue">Unread</nz-tag>
              } @else {
                <nz-tag nzColor="default">Read</nz-tag>
              }
            </td>
            <td>{{ data.sender }}</td>
            <td class="nz-text-ellipsis">{{ data.subject }}</td>
            <td>{{ data.date }}</td>
            <td>
              <a (click)="viewEmail.emit(data.id)">View</a>
              <nz-divider nzType="vertical"></nz-divider>
              <a (click)="deleteEmail.emit(data.id)" class="text-danger">Delete</a>
            </td>
          </tr>
        }
      </tbody>
    </nz-table>
  `
})
export class EmailTableComponent {
  @Input() emails: EmailItem[] = [];
  @Output() viewEmail = new EventEmitter<string>();
  @Output() deleteEmail = new EventEmitter<string>();
}
```
