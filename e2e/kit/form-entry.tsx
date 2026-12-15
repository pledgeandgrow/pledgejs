import { createRoot } from 'react-dom/client';
import { Form } from '../../packages/kit/src/react';
import { defineSchema, f, type FormFieldDescriptor } from '../../packages/kit/src/schema';

// The same input schema the server's action validates with.
const Patch = defineSchema('order_patch', { title: f.string({ min: 3 }), status: f.enum(['open', 'closed'] as const), cost: f.number().optional().writable('orders.price') });
const boot = (window as unknown as { __FORM__: { action: string; csrfToken: string; fields: FormFieldDescriptor[] } }).__FORM__;

createRoot(document.getElementById('root')!).render(<Form action={boot.action} schema={Patch} fields={boot.fields} csrfToken={boot.csrfToken} submitLabel="Create" />);
