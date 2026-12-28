export function renderPageHeaderToolbar(container, { title, subtitle = '', actions = [] }) {
    if (!container) return null;
    container.querySelector(':scope > .page-header-toolbar')?.remove();

    const toolbar = document.createElement('header');
    toolbar.className = 'page-header-toolbar';
    const copy = document.createElement('div');
    copy.className = 'page-header-toolbar-copy';
    const heading = document.createElement('h2');
    heading.textContent = title;
    copy.appendChild(heading);
    if (subtitle) {
        const description = document.createElement('p');
        description.textContent = subtitle;
        copy.appendChild(description);
    }

    const actionGroup = document.createElement('div');
    actionGroup.className = 'page-header-toolbar-actions';
    actions.forEach(({ label, onClick, variant = 'primary' }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `page-header-action ${variant === 'secondary' ? 'secondary' : 'primary'}`;
        button.textContent = label;
        button.addEventListener('click', onClick);
        actionGroup.appendChild(button);
    });

    toolbar.append(copy, actionGroup);
    container.prepend(toolbar);
    return toolbar;
}

export function openFormModal({ title, description = '', fields, submitLabel = 'Save', onSave, variant = '' }) {
    const dialog = document.createElement('dialog');
    dialog.className = `form-modal${variant ? ` form-modal-${variant}` : ''}`;
    dialog.setAttribute('aria-labelledby', 'formModalTitle');
    const panel = document.createElement('div');
    panel.className = 'form-modal-panel';
    const header = document.createElement('header');
    header.className = 'form-modal-header';
    const titleElement = document.createElement('h2');
    titleElement.id = 'formModalTitle';
    titleElement.textContent = title;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'form-modal-close';
    close.setAttribute('aria-label', 'Close form');
    close.textContent = '×';
    close.addEventListener('click', () => dialog.close());
    header.append(titleElement, close);

    const form = document.createElement('form');
    form.className = 'form-modal-form';
    const body = document.createElement('div');
    body.className = 'form-modal-body';
    if (description) {
        const detail = document.createElement('p');
        detail.className = 'form-modal-description';
        detail.textContent = description;
        body.appendChild(detail);
    }
    const grid = document.createElement('div');
    grid.className = 'form-modal-fields';
    fields.forEach(field => {
        const label = document.createElement('label');
        label.className = field.type === 'checkbox' ? 'form-modal-checkbox' : '';
        if (field.step) label.dataset.formStep = String(field.step);
        label.textContent = field.label;
        const control = field.type === 'textarea'
            ? document.createElement('textarea')
            : field.type === 'select'
                ? document.createElement('select')
                : document.createElement('input');
        control.name = field.name;
        control.required = Boolean(field.required);
        if (field.type === 'select') {
            field.options.forEach(option => {
                const element = document.createElement('option');
                element.value = option.value;
                element.textContent = option.label;
                control.appendChild(element);
            });
            if (field.defaultValue !== undefined) control.value = String(field.defaultValue);
            if (field.options.some(option => option.image)) {
                control.hidden = true;
                const picker = document.createElement('div');
                picker.className = 'form-modal-image-select';
                const trigger = document.createElement('button');
                trigger.type = 'button';
                trigger.className = 'form-modal-image-select-trigger';
                trigger.setAttribute('aria-haspopup', 'listbox');
                trigger.setAttribute('aria-expanded', 'false');
                const menu = document.createElement('div');
                menu.className = 'form-modal-image-select-menu';
                menu.setAttribute('role', 'listbox');
                menu.hidden = true;

                const renderTrigger = () => {
                    const option = field.options.find(item => item.value === control.value) || field.options[0];
                    trigger.replaceChildren();
                    if (option?.image) {
                        const image = document.createElement('img');
                        image.src = option.image;
                        image.alt = '';
                        trigger.appendChild(image);
                    }
                    const text = document.createElement('span');
                    text.textContent = option?.label || 'Choose';
                    trigger.appendChild(text);
                };

                field.options.forEach(option => {
                    const item = document.createElement('button');
                    item.type = 'button';
                    item.className = 'form-modal-image-select-option';
                    item.setAttribute('role', 'option');
                    item.setAttribute('aria-selected', String(option.value === control.value));
                    if (option.image) {
                        const image = document.createElement('img');
                        image.src = option.image;
                        image.alt = '';
                        item.appendChild(image);
                    }
                    const text = document.createElement('span');
                    text.textContent = option.label;
                    item.appendChild(text);
                    item.addEventListener('click', () => {
                        control.value = option.value;
                        menu.hidden = true;
                        trigger.setAttribute('aria-expanded', 'false');
                        menu.querySelectorAll('[role="option"]').forEach(element =>
                            element.setAttribute('aria-selected', 'false')
                        );
                        item.setAttribute('aria-selected', 'true');
                        renderTrigger();
                        control.dispatchEvent(new Event('change', { bubbles: true }));
                    });
                    menu.appendChild(item);
                });

                trigger.addEventListener('click', () => {
                    menu.hidden = !menu.hidden;
                    trigger.setAttribute('aria-expanded', String(!menu.hidden));
                });
                control.addEventListener('change', () => {
                    menu.querySelectorAll('[role="option"]').forEach((element, index) => {
                        element.setAttribute('aria-selected', String(field.options[index].value === control.value));
                    });
                    renderTrigger();
                });
                renderTrigger();
                picker.append(control, trigger, menu);
                label.appendChild(picker);
            } else {
                if (field.type !== 'select' || !field.options?.some(option => option.image)) {
                    label.appendChild(control);
                }
            }
        } else if (field.type === 'textarea') {
            control.rows = field.rows || 3;
            control.maxLength = field.maxLength || 1000;
            control.placeholder = field.placeholder || '';
        } else {
            control.type = field.type || 'text';
            if (field.type === 'checkbox') control.checked = Boolean(field.defaultValue);
            if (field.type !== 'file' && field.type !== 'checkbox') {
                control.maxLength = field.maxLength || 180;
                control.placeholder = field.placeholder || '';
                if (field.min !== undefined) control.min = String(field.min);
                if (field.max !== undefined) control.max = String(field.max);
                if (field.step !== undefined) control.step = String(field.step);
                if (field.defaultValue !== undefined) control.value = String(field.defaultValue);
            }
            if (field.accept) control.accept = field.accept;
            if (field.autocomplete) control.autocomplete = field.autocomplete;
        }
        label.appendChild(control);
            if (field.type === 'file') {
                const preview = document.createElement('div');
                preview.className = 'form-modal-file-preview';
                preview.textContent = 'Image preview';
                control.addEventListener('change', () => {
                    const file = control.files?.[0];
                    if (!file) {
                        preview.replaceChildren();
                        preview.textContent = 'Image preview';
                        return;
                    }
                    if (!preview.querySelector('img')) preview.replaceChildren();
                    const image = preview.querySelector('img') || document.createElement('img');
                    image.alt = `${field.label} preview`;
                    image.src = URL.createObjectURL(file);
                    if (!image.isConnected) preview.appendChild(image);
                });
                label.appendChild(preview);
            }
        if (field.help) {
            const help = document.createElement('small');
            help.textContent = field.help;
            label.appendChild(help);
        }
        grid.appendChild(label);
    });
    body.appendChild(grid);

    let currentStep = 1;
    let stepper = null;
    if (variant === 'store') {
        stepper = document.createElement('div');
        stepper.className = 'form-modal-stepper';
        stepper.innerHTML = `
          <div class="form-modal-step active" data-step-indicator="1"><span>1</span><strong>Business identity</strong></div>
          <div class="form-modal-step" data-step-indicator="2"><span>2</span><strong>Operations</strong></div>
          <div class="form-modal-step" data-step-indicator="3"><span>3</span><strong>Menu</strong></div>`;
        body.insertBefore(stepper, grid);
        grid.querySelectorAll('[data-form-step]').forEach(label => {
            label.hidden = label.dataset.formStep !== '1';
        });
    }

    const status = document.createElement('p');
    status.className = 'form-modal-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const footer = document.createElement('footer');
    footer.className = 'form-modal-footer';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'merchant-button-secondary';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'page-header-action primary';
    submit.textContent = submitLabel;
    if (variant === 'store') {
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'merchant-button-secondary';
        back.textContent = 'Back';
        back.hidden = true;
        const next = document.createElement('button');
        next.type = 'button';
        next.className = 'page-header-action primary';
        next.textContent = 'Continue';
        const showStep = step => {
            currentStep = step;
            grid.querySelectorAll('[data-form-step]').forEach(label => {
                label.hidden = label.dataset.formStep !== String(step);
            });
            stepper?.querySelectorAll('[data-step-indicator]').forEach(indicator => {
                indicator.classList.toggle('active', indicator.dataset.stepIndicator === String(step));
                indicator.classList.toggle('complete', Number(indicator.dataset.stepIndicator) < step);
            });
            back.hidden = step === 1;
            next.hidden = step === 3;
            submit.hidden = step !== 3;
            body.scrollTo({ top: 0, behavior: 'smooth' });
        };
        back.addEventListener('click', () => showStep(Math.max(1, currentStep - 1)));
        next.addEventListener('click', () => {
            const controls = [...grid.querySelectorAll('[data-form-step]')]
                .filter(label => label.dataset.formStep === String(currentStep))
                .flatMap(label => [...label.querySelectorAll('input, select, textarea')]);
            if (!controls.every(control => control.reportValidity())) return;
            showStep(Math.min(3, currentStep + 1));
        });
        footer.append(cancel, back, next, submit);
        submit.hidden = true;
    } else {
        footer.append(cancel, submit);
    }
    form.append(body, status, footer);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        submit.disabled = true;
        status.textContent = 'Saving…';
        try {
            const values = Object.fromEntries(new FormData(form).entries());
            for (const field of fields) {
                if (field.type === 'checkbox') {
                    values[field.name] = form.elements.namedItem(field.name).checked;
                }
            }
            const saved = await onSave(values);
            if (saved !== false) dialog.close();
            else status.textContent = 'The changes were not saved. Review the message and try again.';
        } catch (error) {
            console.error(`Unable to save ${title.toLocaleLowerCase()}.`, error);
            status.textContent = error.message || 'The changes could not be saved. Please try again.';
        } finally {
            submit.disabled = false;
        }
    });

    panel.append(header, form);
    dialog.appendChild(panel);
    dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
        dialog.remove();
    }, { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
    form.querySelector('input, select, textarea')?.focus();
    return dialog;
}
