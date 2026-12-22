import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Avatar } from '../../shared/ui/avatar';

/** A member shown as a small picture (online row, "seen by"). */
export interface Person {
  id: string;
  name: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

interface PeopleDialogData {
  title: string;
  people: Person[];
}

/** List of people; tapping one opens their profile. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatDialogModule, Avatar],
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>
      <ul class="people" role="list">
        @for (p of data.people; track p.id) {
          <li>
            <a [routerLink]="['/members', p.id]" mat-dialog-close>
              <app-avatar
                [path]="p.avatarPath"
                [url]="p.avatarUrl"
                [name]="p.name"
                [size]="36"
                [presenceOf]="p.id"
              />
              {{ p.name }}
            </a>
          </li>
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    .people {
      list-style: none;
      margin: 0;
      padding: 0;
      min-inline-size: min(280px, 70vw);
    }
    a {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 0;
      color: inherit;
      text-decoration: none;
    }
  `,
})
export class PeopleDialog {
  protected readonly data = inject<PeopleDialogData>(MAT_DIALOG_DATA);
}

function openPeople(dialog: MatDialog, title: string, people: Person[]): void {
  dialog.open(PeopleDialog, { data: { title, people }, autoFocus: 'dialog' });
}

/** Overlapping small pictures + "+N"; tap for the full list. */
@Component({
  selector: 'app-people-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, NgTemplateOutlet],
  template: `
    <ng-template #pics>
      @for (p of people().slice(0, max()); track p.id) {
        <app-avatar
          [path]="p.avatarPath"
          [url]="p.avatarUrl"
          [name]="p.name"
          [size]="size()"
          [presenceOf]="dots() ? p.id : null"
        />
      }
      @if (people().length > max()) {
        <span class="more">+{{ people().length - max() }}</span>
      }
    </ng-template>
    @if (static()) {
      <span class="row" [attr.aria-label]="label()" role="img">
        <ng-container [ngTemplateOutlet]="pics" />
      </span>
    } @else {
      <button type="button" class="row" [attr.aria-label]="label()" (click)="open()">
        <ng-container [ngTemplateOutlet]="pics" />
      </button>
    }
  `,
  styles: `
    .row {
      display: inline-flex;
      align-items: center;
      padding: 2px;
      border: 0;
      border-radius: 16px;
      background: none;
      color: inherit;
      cursor: pointer;
    }
    .row:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
    }
    app-avatar + app-avatar {
      margin-inline-start: -4px;
      box-shadow: 0 0 0 2px var(--mat-sys-surface);
    }
    .more {
      margin-inline-start: 4px;
      font: var(--mat-sys-label-small);
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class PeopleRow {
  private readonly dialog = inject(MatDialog);

  readonly people = input.required<Person[]>();
  /** Dialog title and accessible label, e.g. "Online now" or "Seen by". */
  readonly title = input.required<string>();
  readonly max = input(5);
  readonly size = input(20);
  /** Show online dots on the pictures. */
  readonly dots = input(false);
  /** Pictures only: the parent handles taps (e.g. the Seen-by sheet). */
  readonly static = input(false);

  protected label(): string {
    const names = this.people().map((p) => p.name);
    return `${this.title()}: ${names.join(', ')}`;
  }

  protected open(): void {
    openPeople(this.dialog, this.title(), this.people());
  }
}
