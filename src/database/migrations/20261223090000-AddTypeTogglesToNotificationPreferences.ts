import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Adds per-type notification opt-outs (matches, messages, promotions) to
 * user_notification_preferences. All default to true so existing users keep
 * receiving every notification type until they change it.
 */
export class AddTypeTogglesToNotificationPreferences20261223090000 implements MigrationInterface {
  name = 'AddTypeTogglesToNotificationPreferences20261223090000';

  private readonly table = 'user_notification_preferences';
  private readonly columns: TableColumn[] = [
    new TableColumn({
      name: 'matches_enabled',
      type: 'boolean',
      default: true,
    }),
    new TableColumn({
      name: 'messages_enabled',
      type: 'boolean',
      default: true,
    }),
    new TableColumn({
      name: 'promotions_enabled',
      type: 'boolean',
      default: true,
    }),
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable(this.table);
    if (!table) return;

    for (const column of this.columns) {
      if (!table.columns.some((existing) => existing.name === column.name)) {
        await queryRunner.addColumn(this.table, column);
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable(this.table);
    if (!table) return;

    for (const column of this.columns) {
      if (table.columns.some((existing) => existing.name === column.name)) {
        await queryRunner.dropColumn(this.table, column.name);
      }
    }
  }
}
