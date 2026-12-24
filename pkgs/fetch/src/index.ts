/**
 * The classes of the Fetch Standard. Inside this package their names begin with `Fetch`, because Perry mixes up types
 * that are named like its own. For games, `renameFetchImports.mjs` of the Studio does the same before Perry sees them.
 */

export {
  FetchBlob as Blob,
  FetchFile as File,
  FetchFormData as FormData,
  type FetchBlobPart as BlobPart,
  type FetchBodyInit as BodyInit,
  type FetchFormDataValue as FormDataEntryValue,
} from './body.ts';
export { FetchHeaders as Headers, type FetchHeadersInit as HeadersInit } from './headers.ts';
export {
  FetchRequest as Request,
  FetchResponse as Response,
  type FetchInput as RequestInfo,
  type FetchRequestInit as RequestInit,
  type FetchResponseInit as ResponseInit,
  type FetchResponseType as ResponseType,
  type ReceivedResponse,
} from './messages.ts';
export {
  FetchStream as ReadableStream,
  type FetchStreamController as ReadableStreamDefaultController,
  type FetchStreamReader as ReadableStreamDefaultReader,
  type FetchStreamSource as UnderlyingSource,
  type ReadableLike,
  wrapStream,
} from './stream.ts';
