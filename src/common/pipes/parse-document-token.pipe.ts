import {
  Injectable,
  NotFoundException,
  PipeTransform,
} from '@nestjs/common';

const DOCUMENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Parses an opaque document share token; malformed and unknown tokens look identical. */
@Injectable()
export class ParseDocumentTokenPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value !== 'string' || !DOCUMENT_TOKEN_PATTERN.test(value)) {
      throw new NotFoundException('Link not found');
    }
    return value;
  }
}
