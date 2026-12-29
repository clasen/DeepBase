import { DeepBase } from 'deepbase';
import { BloodDriver } from './BloodDriver.js';

/** A DeepBase that stores its data in one deepblood file. */
export class DeepBlood extends DeepBase {
  /**
   * @param {object} storage - BloodDriver options
   * @param {object} [options] - DeepBase options
   */
  constructor(storage, options) {
    super(new BloodDriver(storage), options);
  }
}

export default DeepBlood;
