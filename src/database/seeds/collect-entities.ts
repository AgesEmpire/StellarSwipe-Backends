import { getMetadataArgsStorage } from 'typeorm';

type EntityClass = new () => object;

/**
 * The given entities plus every entity reachable through their relations.
 * TypeORM needs the targets of all relations registered, and globbing `src/`
 * would also load prototype entities that do not compile.
 */
export function collectEntities(roots: EntityClass[]): EntityClass[] {
  const found = new Set<EntityClass>();
  const pending = [...roots];

  while (pending.length > 0) {
    const entity = pending.pop()!;
    if (found.has(entity)) continue;
    found.add(entity);

    for (const relation of getMetadataArgsStorage().filterRelations(entity)) {
      const target =
        typeof relation.type === 'function'
          ? (relation.type as () => unknown)()
          : relation.type;
      if (typeof target !== 'function') {
        throw new Error(
          `Cannot resolve ${entity.name}.${relation.propertyName}`,
        );
      }
      pending.push(target as EntityClass);
    }
  }

  return [...found];
}
