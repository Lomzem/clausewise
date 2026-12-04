import { handle } from './handler';

export default {
  fetch: (request: Request) => handle(request)
};
