import { SwipesController } from './swipes.controller';
import { SwipesService } from './swipes.service';
import { SwipeDirection } from './entities/swipe.entity';

describe('SwipesController', () => {
  it('delegates POST /swipes to the service', async () => {
    const result = { swipe: { id: 'swipe-id' } as any, match: null };
    const service = {
      createSwipe: jest.fn().mockResolvedValue(result),
    } as unknown as SwipesService;
    const controller = new SwipesController(service);
    const dto = {
      swiperId: '11111111-1111-4111-8111-111111111111',
      targetId: '22222222-2222-4222-8222-222222222222',
      direction: SwipeDirection.LIKE,
    };

    await expect(controller.createSwipe(dto)).resolves.toBe(result);
    expect(service.createSwipe).toHaveBeenCalledWith(dto);
  });
});
