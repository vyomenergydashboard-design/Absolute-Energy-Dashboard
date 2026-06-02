import * as React from 'react';
import { useTranslate } from '../redux/componentHooks';
import { useAppDispatch } from '../redux/reduxHooks';
import { setYMax, setYMin, changeSliderRange } from '../redux/slices/graphSlice';
import { TimeInterval } from '../../../common/TimeInterval';

/**
 * Component to control the Y-Axis RangeMin/Max
 */
export default function YAxisRangeComponent() {
    const translate = useTranslate();
    const dispatch = useAppDispatch();

    return (
        <div style={{ marginLeft: '10px', display: 'flex', alignItems: 'center' }}>
            <div
                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', color: '#6B7280', padding: '4px', borderRadius: '4px' }}
                title={translate('autoscale') || 'Autoscale'}
                onClick={() => {
                    dispatch(setYMin(undefined));
                    dispatch(setYMax(undefined));
                    dispatch(changeSliderRange(TimeInterval.unbounded()));
                }}
            >
                <span className="material-symbols-rounded" style={{ fontSize: '20px' }}>zoom_out_map</span>
            </div>
        </div>
    );
}
