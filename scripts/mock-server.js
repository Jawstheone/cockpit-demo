/** Demarre le serveur en mode simule, sans dependre de la syntaxe du shell
 *  (marche pareil sur macOS, Linux et Windows). */
process.env.MOCK = '1';
await import('../server/index.js');
