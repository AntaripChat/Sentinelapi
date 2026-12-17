// @prisma/client lists the Prisma CLI and TypeScript as optional peers, so pnpm would put both
// in the production image. The client does not need them at runtime.
export const hooks = {
  readPackage(pkg) {
    if (pkg.name === '@prisma/client') {
      for (const peer of ['prisma', 'typescript']) {
        delete pkg.peerDependencies?.[peer];
        delete pkg.peerDependenciesMeta?.[peer];
      }
    }
    return pkg;
  },
};
