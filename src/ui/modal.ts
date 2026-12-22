/*
 * Copyright 2026 Andreas Huber
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @author Andreas Huber
 */

import { t } from '../core/i18n';
import { element } from './dom';

/**
 * A modal dialog with a form, a title and buttons at the bottom. Submit buttons close it with their value; Escape and
 * the cancel button close it with none.
 */
export class Modal {
  readonly dialog: HTMLDialogElement;
  readonly form = element('form');

  constructor(className: string) {
    this.dialog = element('dialog', className);
    this.form.method = 'dialog';
  }

  /** Closes the dialog with its value. The first submit button answers the Enter key. */
  submit(text: string, value = 'ok'): HTMLButtonElement {
    const button = element('button', 'primary', text);
    button.value = value;
    return button;
  }

  /** A button that does not submit, such as one that closes without an answer. */
  button(text: string, action: () => void): HTMLButtonElement {
    const button = element('button', '', text);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }

  cancel(text = t('Abbrechen', 'Cancel')): HTMLButtonElement {
    return this.button(text, () => this.dialog.close());
  }

  /** The row of buttons. `space` pushes the ones after it to the right. */
  actions(...items: Array<HTMLElement | 'space'>): HTMLDivElement {
    const row = element('div', 'actions');
    row.append(...items.map((item) => (item === 'space' ? element('span', 'toolbar-space') : item)));
    return row;
  }

  /** Shows the dialog and resolves, once it is closed and removed, to what `result` makes of its value. */
  show<T>(title: string, content: ReadonlyArray<HTMLElement>, { focus, result }: { focus?: () => void; result: (value: string) => T }): Promise<T> {
    this.form.append(element('h2', '', title), ...content);
    this.dialog.append(this.form);
    document.body.append(this.dialog);
    return new Promise((resolve) => {
      this.dialog.addEventListener('close', () => {
        this.dialog.remove();
        resolve(result(this.dialog.returnValue));
      });
      this.dialog.showModal();
      focus?.();
    });
  }
}
