import { EmployeeExtrasModel } from './employeeExtras.model.js';
import { EmployeeModel } from './employeeMaster.model.js';
import { ApiError } from '../../utils/apiError.js';
import { isValidEmpCode, normalizeEmpCode } from '../../utils/empCode.js';

/** The app sends a 192px JPEG (about 10-25 KB). This is a generous ceiling, not the expected size. */
export const MAX_PHOTO_CHARS = 120_000;
const PHOTO_PATTERN = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const hasMagicBytes = (type: string, bytes: Buffer): boolean => {
  if (type === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  // webp: "RIFF" .... "WEBP"
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
};

/** Accepts only a real, small jpeg / png / webp data URL. Throws a validation error otherwise. */
export const validatePhoto = (value: unknown): string => {
  if (typeof value !== 'string' || !value) throw ApiError.validation('photo must be an image.', [{ field: 'photo', issue: 'Required' }]);
  if (value.length > MAX_PHOTO_CHARS) throw ApiError.validation('That picture is too large. Please choose a smaller one.', [{ field: 'photo', issue: 'Too large' }]);
  const m = PHOTO_PATTERN.exec(value);
  if (!m) throw ApiError.validation('The picture must be a JPG, PNG or WebP image.', [{ field: 'photo', issue: 'Invalid format' }]);
  if (!hasMagicBytes(m[1], Buffer.from(m[2], 'base64'))) throw ApiError.validation('That file is not a valid image.', [{ field: 'photo', issue: 'Not an image' }]);
  return value;
};

const AVATAR_PATTERN = /^[a-z0-9-]{1,32}$/;

export interface EmployeeExtrasDTO {
  empCode: string;
  photo: string | null;
  avatar: string | null;
}

class EmployeeExtrasService {
  private async requireEmployee(raw: unknown): Promise<string> {
    const empCode = normalizeEmpCode(raw);
    if (!isValidEmpCode(empCode)) throw ApiError.validation('Invalid employee code.', [{ field: 'empCode', issue: 'Invalid' }]);
    if (!(await EmployeeModel.exists({ empCode }))) throw ApiError.notFound('Employee not found.');
    return empCode;
  }

  public async get(rawEmpCode: unknown): Promise<EmployeeExtrasDTO> {
    const empCode = await this.requireEmployee(rawEmpCode);
    const doc = await EmployeeExtrasModel.findOne({ empCode }).lean();
    return { empCode, photo: doc?.photo ?? null, avatar: doc?.avatar ?? null };
  }

  /**
   * Sets the picture. `photo` (an uploaded picture) and `avatar` (a built-in character) are alternatives:
   * giving one a value clears the other, and null clears it. A key that is not sent is left alone.
   */
  public async setPicture(rawEmpCode: unknown, input: { photo?: unknown; avatar?: unknown }, updatedBy: string): Promise<EmployeeExtrasDTO> {
    const empCode = await this.requireEmployee(rawEmpCode);
    const set: Record<string, unknown> = { updatedBy };
    const unset: Record<string, 1> = {};

    if (input.photo !== undefined) {
      if (input.photo === null) unset.photo = 1; else { set.photo = validatePhoto(input.photo); unset.avatar = 1; }
    }
    if (input.avatar !== undefined) {
      if (input.avatar === null) unset.avatar = 1;
      else {
        if (typeof input.avatar !== 'string' || !AVATAR_PATTERN.test(input.avatar)) throw ApiError.validation('avatar is not valid.', [{ field: 'avatar', issue: 'Invalid' }]);
        set.avatar = input.avatar;
        unset.photo = 1;
      }
    }
    if (input.photo === undefined && input.avatar === undefined) throw ApiError.validation('Nothing to update.', [{ field: 'photo', issue: 'Required' }]);
    if (set.photo !== undefined) delete unset.photo;
    if (set.avatar !== undefined) delete unset.avatar;

    await EmployeeExtrasModel.updateOne(
      { empCode },
      { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { empCode } },
      { upsert: true }
    );
    return this.get(empCode);
  }
}

export const employeeExtrasService = new EmployeeExtrasService();
