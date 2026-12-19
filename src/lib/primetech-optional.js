/**
 * PrimeTech procedures are an optional companion, not a hard dependency of the
 * SDK. Core commands must keep working when the package is absent (or fails to
 * load); features that need it check `primetech` and report the reason.
 */
function load(specifier = '@inneranimalmedia/primetech-procedures') {
  return import(specifier).then(
    (module) => ({ module, reason: null }),
    (error) => {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' || error?.code === 'MODULE_NOT_FOUND') {
        return { module: null, reason: String(error.message || error).split('\n')[0].slice(0, 200) };
      }
      throw error;
    },
  );
}

const loaded = await load();
const loadedHosted = await load('@inneranimalmedia/primetech-procedures/hosted');
export const primetechHosted = loadedHosted.module;
export const primetech = loaded.module;
export const primetechUnavailableReason = loaded.reason;
export const EMPTY_PROCEDURE_CATALOG = Object.freeze({
  list: () => [],
  get: () => { throw new Error('primetech_procedures_not_installed'); },
});
