import config from '../../config.js';
import { createLocalStorage } from './local.js';
import { createS3Storage } from './s3.js';

let singleton = null;

export function getStorage() {
  if (!singleton) {
    singleton =
      config.storage.backend === 's3' && config.storage.s3Bucket && config.storage.s3AccessKeyId
        ? createS3Storage()
        : createLocalStorage();
  }
  return singleton;
}

export { createLocalStorage, createS3Storage };
