import { Id } from '@convex/_generated/dataModel';

export interface DriverClass {
  _id: Id<'driverClasses'>;
  seriesId: Id<'series'>;
  className: string;
  displayName: string;
  createdAt: number;
}
