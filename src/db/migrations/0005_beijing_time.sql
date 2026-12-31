-- Keep the existing p1_append date check aligned with the service clock.
-- Historical entries retain their original day and local_time.
UPDATE public.accounts SET zone = 'Asia/Shanghai' WHERE zone <> 'Asia/Shanghai';
