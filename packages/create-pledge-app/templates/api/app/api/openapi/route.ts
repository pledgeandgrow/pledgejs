const json = (schema: object) => ({ 'application/json': { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const answer = (description: string, schema: object) => ({ description, content: json(schema) });
const error = (description: string) => answer(description, ref('Error'));

const fields = {
  name: { type: 'string', minLength: 1, maxLength: 120 },
  description: { type: 'string', maxLength: 2000 },
  done: { type: 'boolean', default: false },
};
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };

/** Keep it in step with the routes: `npm test` calls every endpoint described here. */
const description = {
  openapi: '3.1.0',
  info: { title: 'Items API', version: '1.0.0' },
  paths: {
    '/api/items': {
      get: {
        operationId: 'listItems',
        summary: 'List items',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
          { name: 'done', in: 'query', schema: { type: 'boolean' } },
          { name: 'q', in: 'query', description: 'Text in the name', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['created_at', '-created_at', 'updated_at', '-updated_at', 'name', '-name'], default: 'created_at' } },
        ],
        responses: {
          200: answer('One page of items', {
            type: 'object',
            required: ['items', 'total', 'limit', 'offset'],
            properties: { items: { type: 'array', items: ref('Item') }, total: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' } },
          }),
          422: error('Invalid query'),
        },
      },
      post: {
        operationId: 'createItem',
        summary: 'Create an item',
        requestBody: { required: true, content: json({ type: 'object', required: ['name'], properties: fields }) },
        responses: { 201: answer('The new item', ref('Item')), 400: error('Not a JSON object'), 422: error('Validation failed'), 507: error('The store is full') },
      },
    },
    '/api/items/{id}': {
      parameters: [id],
      get: { operationId: 'getItem', summary: 'Get one item', responses: { 200: answer('The item', ref('Item')), 404: error('Item not found') } },
      patch: {
        operationId: 'updateItem',
        summary: 'Change some fields of an item',
        requestBody: { required: true, content: json({ type: 'object', properties: fields }) },
        responses: { 200: answer('The changed item', ref('Item')), 400: error('Not a JSON object'), 404: error('Item not found'), 422: error('Validation failed') },
      },
      delete: { operationId: 'deleteItem', summary: 'Delete an item', responses: { 204: { description: 'Deleted' }, 404: error('Item not found') } },
    },
  },
  components: {
    schemas: {
      Item: {
        type: 'object',
        required: ['id', 'name', 'done', 'created_at', 'updated_at'],
        properties: { id: { type: 'string', format: 'uuid' }, ...fields, created_at: { type: 'string', format: 'date-time' }, updated_at: { type: 'string', format: 'date-time' } },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: { error: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } } },
      },
    },
  },
};

/** GET /api/openapi — import it in Postman or Bruno, or generate a client from it. */
export async function GET() {
  return Response.json(description);
}
